import Darwin
import Foundation

private final class BrokerPeer {
    let fd: Int32
    let lines = Lines()
    let deadline = now() + 3
    var phase = 0
    var clientNonce = ""
    var serverNonce = ""
    var nextSequence = 4

    init(_ fd: Int32) { self.fd = fd }
    deinit { close(fd) }
}

final class LifecycleBroker {
    private let gate: OpaquePointer
    private let listener: OpaquePointer
    private let listenerFD: Int32
    private let control = Lines()
    private let born = now()
    private var peer: BrokerPeer?
    private var registered = false
    private var active = false
    private var requestNumber = 0
    private var connectionCount = 0
    private var pending: (id: String, sequence: Int, deadline: Double)?
    private var lastRootCheck = 0.0

    init(path: String) throws {
        guard let gate = wl_gate_create(true) else { throw ProtocolFailure.identity }
        self.gate = gate
        guard let listener = wl_listener_open(path) else {
            wl_gate_destroy(gate)
            throw ProtocolFailure.closed
        }
        self.listener = listener
        listenerFD = wl_listener_descriptor(listener)
    }

    deinit {
        wl_listener_close(listener)
        wl_gate_destroy(gate)
    }

    func run() throws {
        try writeFrame(STDOUT_FILENO, ["type": "ready", "protocol": Wire.version,
            "pid": wl_gate_pid(gate), "version": wl_gate_version(gate)])
        while true {
            guard now() - born < 8 * 3600, active || now() - born < 120 else {
                throw ProtocolFailure.deadline
            }
            if registered, now() - lastRootCheck >= 1 {
                guard wl_gate_roots_current(gate) else { throw ProtocolFailure.identity }
                lastRootCheck = now()
            }
            if let pending, now() >= pending.deadline { throw ProtocolFailure.deadline }
            if let peer, peer.phase < 3, now() >= peer.deadline { disconnect() }
            var descriptors = [
                pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0),
                pollfd(fd: listenerFD, events: registered ? Int16(POLLIN) : 0, revents: 0),
                pollfd(fd: peer?.fd ?? -1, events: Int16(POLLIN), revents: 0),
            ]
            let count = poll(&descriptors, nfds_t(descriptors.count), control.hasLine ? 0 : 200)
            if count < 0, errno != EINTR { throw ProtocolFailure.closed }
            if descriptors[0].revents != 0 { try control.read(STDIN_FILENO) }
            if let command = try control.take(), try handleControl(command) { return }
            if descriptors[1].revents != 0 {
                let fd = wl_socket_accept(listenerFD)
                if fd >= 0 {
                    if peer != nil || connectionCount >= 16 { close(fd) }
                    else { connectionCount += 1; peer = BrokerPeer(fd) }
                }
            }
            if descriptors[2].revents != 0, let peer, peer.fd == descriptors[2].fd {
                do {
                    try peer.lines.read(peer.fd)
                    guard pending == nil else { throw ProtocolFailure.invalid }
                    if let frame = try peer.lines.take(exclusive: true) { try handlePeer(frame, peer) }
                } catch {
                    if pending != nil { throw error }
                    disconnect()
                }
            }
        }
    }

    private func disconnect() {
        peer = nil
        wl_gate_detach(gate)
    }

    private func handleControl(_ command: [String: Any]) throws -> Bool {
        let id = try Wire.identifier(command["id"])
        switch command["type"] as? String {
        case "register":
            try Wire.keys(command, ["type", "id", "anchorMode", "anchorPid", "shellPid", "codexNativePath", "launcherPaths"])
            guard !registered, let paths = command["launcherPaths"] as? [String], paths.count <= 4 else {
                throw ProtocolFailure.invalid
            }
            let anchor = try Wire.integer(command["anchorPid"], minimum: 1)
            let shell = try Wire.integer(command["shellPid"], minimum: 1)
            let mode = try AnchorMode(command["anchorMode"])
            let codex = try Wire.path(command["codexNativePath"])
            let launchers = try paths.map { try Wire.path($0) }
            let copies = launchers.map { strdup($0) }
            defer { copies.forEach { free($0) } }
            guard copies.allSatisfy({ $0 != nil }) else { throw ProtocolFailure.invalid }
            let pointers = copies.map { $0.map { UnsafePointer<CChar>($0) } }
            let accepted = pointers.withUnsafeBufferPointer { buffer in
                wl_gate_register(gate, mode.native, Int32(anchor), Int32(shell), codex, buffer.baseAddress, buffer.count)
            }
            guard accepted, wl_gate_anchor_mode(gate) == mode.native else { throw ProtocolFailure.identity }
            registered = true
            try writeFrame(STDOUT_FILENO, ["type": "registered", "id": id,
                "anchorMode": mode.rawValue,
                "anchorPid": wl_gate_anchor_pid(gate), "anchorVersion": wl_gate_anchor_version(gate),
                "shellPid": wl_gate_shell_pid(gate), "shellVersion": wl_gate_shell_version(gate)])
        case "activate":
            try Wire.keys(command, ["type", "id"])
            guard registered, !active, wl_gate_roots_current(gate) else { throw ProtocolFailure.identity }
            active = true
            try writeFrame(STDOUT_FILENO, ["type": "activated", "id": id])
        case "revoke":
            try Wire.keys(command, ["type", "id"])
            disconnect()
            try writeFrame(STDOUT_FILENO, ["type": "revoked", "id": id])
            return true
        case "response":
            try Wire.keys(command, ["type", "id", "result"])
            guard let pending, id == pending.id, let peer, peer.phase == 3,
                  let result = command["result"] as? [String: Any],
                  wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            try Wire.validateHostResult(result)
            try writeFrame(peer.fd, ["v": Wire.version, "type": "result", "seq": pending.sequence, "result": result])
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            self.pending = nil
        default: throw ProtocolFailure.invalid
        }
        return false
    }

    private func handlePeer(_ frame: [String: Any], _ peer: BrokerPeer) throws {
        switch peer.phase {
        case 0:
            let (client, _) = try handshake(frame, type: "hello", sequence: 0)
            guard wl_gate_attach(gate, peer.fd) else { throw ProtocolFailure.identity }
            peer.clientNonce = client
            peer.serverNonce = try Wire.freshNonce()
            try writeFrame(peer.fd, handshakeFrame("challenge", 1, client, peer.serverNonce), deadline: peer.deadline)
            peer.phase = 2
        case 2:
            _ = try handshake(frame, type: "echo", sequence: 2,
                              client: peer.clientNonce, server: peer.serverNonce)
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            try writeFrame(STDOUT_FILENO, ["type": "authenticated",
                "codexPid": wl_gate_codex_pid(gate), "codexVersion": wl_gate_codex_version(gate)],
                deadline: peer.deadline)
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            try writeFrame(peer.fd, handshakeFrame("ready", 3, peer.clientNonce, peer.serverNonce), deadline: peer.deadline)
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            peer.phase = 3
        case 3:
            try Wire.keys(frame, ["v", "type", "seq", "operation", "requestId"],
                          optional: ["outcome", "body", "question", "questionId", "waitMs"])
            guard try Wire.integer(frame["v"]) == Wire.version, frame["type"] as? String == "call",
                  try Wire.integer(frame["seq"], minimum: 4) == peer.nextSequence,
                  let operation = frame["operation"] as? String,
                  wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            var arguments = frame
            for key in ["v", "type", "seq", "operation"] { arguments.removeValue(forKey: key) }
            let call = try LifecycleCall(operation: operation, arguments: arguments)
            let sequence = peer.nextSequence
            peer.nextSequence += 1
            guard requestNumber < 1024 else { throw ProtocolFailure.invalid }
            requestNumber += 1
            if !active {
                try writeFrame(peer.fd, ["v": Wire.version, "type": "result", "seq": sequence,
                    "result": ["ok": false, "transport_error": "not_active"]])
                return
            }
            let id = "r\(requestNumber)"
            pending = (id, sequence, now() + 120)
            var event = call.fields
            event["type"] = "request"
            event["id"] = id
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
            try writeFrame(STDOUT_FILENO, event)
            guard wl_gate_peer_current(gate, peer.fd) else { throw ProtocolFailure.identity }
        default: throw ProtocolFailure.invalid
        }
    }
}

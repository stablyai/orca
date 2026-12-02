import Darwin
import Foundation

final class LifecycleMCPClient {
    private let gate: OpaquePointer
    private let socket: Int32
    private let hostPID: Int32
    private let hostVersion: UInt32
    private let input = Lines()
    private let replies = Lines()
    private let born = now()
    private var initialized = false
    private var sequence = 4
    private var pending: (id: Any, sequence: Int, deadline: Double)?

    init(path: String, pid: Int32, version: UInt32) throws {
        guard let gate = wl_gate_create(false) else { throw ProtocolFailure.identity }
        self.gate = gate
        socket = wl_socket_connect(path)
        hostPID = pid
        hostVersion = version
        guard socket >= 0 else {
            wl_gate_destroy(gate)
            throw ProtocolFailure.closed
        }
    }

    deinit { close(socket); wl_gate_destroy(gate) }

    private func authenticate() throws {
        let deadline = now() + 3
        let client = try Wire.freshNonce()
        try writeFrame(socket, handshakeFrame("hello", 0, client), deadline: deadline)
        let challenge = try waitFrame(socket, reader: replies, deadline: deadline)
        let (_, server) = try handshake(challenge, type: "challenge", sequence: 1, client: client)
        guard let server, wl_gate_host_current(gate, socket, hostPID, hostVersion) else {
            throw ProtocolFailure.identity
        }
        try writeFrame(socket, handshakeFrame("echo", 2, client, server), deadline: deadline)
        _ = try handshake(waitFrame(socket, reader: replies, deadline: deadline), type: "ready",
                          sequence: 3, client: client, server: server)
        guard wl_gate_host_current(gate, socket, hostPID, hostVersion) else { throw ProtocolFailure.identity }
    }

    func run() throws {
        try authenticate()
        var lastCheck = now()
        while now() - born < 8 * 3600 {
            if now() - lastCheck >= 1 {
                guard wl_gate_host_current(gate, socket, hostPID, hostVersion) else { throw ProtocolFailure.identity }
                lastCheck = now()
            }
            if let pending, now() >= pending.deadline { throw ProtocolFailure.deadline }
            var descriptors = [pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0),
                               pollfd(fd: socket, events: Int16(POLLIN), revents: 0)]
            let count = poll(&descriptors, nfds_t(descriptors.count), input.hasLine ? 0 : 200)
            if count < 0, errno != EINTR { throw ProtocolFailure.closed }
            if descriptors[1].revents != 0 {
                try replies.read(socket)
                if let reply = try replies.take(exclusive: true) { try handleReply(reply) }
            }
            if descriptors[0].revents != 0 { try input.read(STDIN_FILENO) }
            if let request = try input.take() { try handleMCP(request) }
        }
        throw ProtocolFailure.deadline
    }

    private func handleReply(_ reply: [String: Any]) throws {
        try Wire.keys(reply, ["v", "type", "seq", "result"])
        guard let pending, try Wire.integer(reply["v"]) == Wire.version, reply["type"] as? String == "result",
              try Wire.integer(reply["seq"]) == pending.sequence,
              let result = reply["result"] as? [String: Any],
              wl_gate_host_current(gate, socket, hostPID, hostVersion) else { throw ProtocolFailure.identity }
        try writeFrame(STDOUT_FILENO, Wire.mcpToolReply(id: pending.id, result: result))
        guard wl_gate_host_current(gate, socket, hostPID, hostVersion) else { throw ProtocolFailure.identity }
        self.pending = nil
    }

    private func answer(_ id: Any, _ result: [String: Any]) throws {
        try writeFrame(STDOUT_FILENO, ["jsonrpc": "2.0", "id": id, "result": result])
    }

    private func rpcError(_ id: Any, code: Int, message: String) throws {
        try writeFrame(STDOUT_FILENO, ["jsonrpc": "2.0", "id": id,
                                     "error": ["code": code, "message": message]])
    }

    private func handleMCP(_ request: [String: Any]) throws {
        try Wire.keys(request, ["jsonrpc", "method"], optional: ["id", "params"])
        guard request["jsonrpc"] as? String == "2.0", let method = request["method"] as? String else {
            throw ProtocolFailure.invalid
        }
        guard let id = request["id"] else {
            guard ["notifications/initialized", "notifications/cancelled"].contains(method) else {
                throw ProtocolFailure.invalid
            }
            // Cancellation revokes this connection; durable receipt remains host-owned.
            if method == "notifications/cancelled" { throw ProtocolFailure.closed }
            return
        }
        if id is String { _ = try Wire.identifier(id) }
        else { _ = try Wire.integer(id, minimum: 0) }
        var params: [String: Any] = [:]
        if let value = request["params"] {
            guard let object = value as? [String: Any] else { throw ProtocolFailure.invalid }
            params = object
        }
        if let metadata = params.removeValue(forKey: "_meta"), !(metadata is [String: Any]) {
            throw ProtocolFailure.invalid
        }
        switch method {
        case "initialize":
            guard !initialized, pending == nil else { throw ProtocolFailure.invalid }
            try Wire.keys(params, ["protocolVersion", "capabilities", "clientInfo"])
            guard params["protocolVersion"] is String, params["capabilities"] is [String: Any],
                  params["clientInfo"] is [String: Any] else { throw ProtocolFailure.invalid }
            initialized = true
            try answer(id, ["protocolVersion": "2025-06-18", "capabilities": ["tools": [:]],
                "serverInfo": ["name": "orca-worker-lifecycle", "version": String(Wire.version)],
                "instructions": "Only this worker's worker_done, heartbeat, check, ask, ask_resume, and receipt are available. check and ask_resume consume delivered messages. Tool completion is not lifecycle acceptance; inspect the structured result and saved receipt. Cancellation closes this transport without undoing saved mutations or questions."])
        case "ping":
            try Wire.keys(params, [])
            try answer(id, [:])
        case "tools/list":
            guard initialized else { throw ProtocolFailure.invalid }
            try Wire.keys(params, [])
            try answer(id, ["tools": Self.tools])
        case "tools/call":
            guard initialized else { throw ProtocolFailure.invalid }
            if pending != nil { try rpcError(id, code: -32600, message: "One request may be pending"); return }
            do {
                try Wire.keys(params, ["name", "arguments"])
                guard let name = params["name"] as? String, let arguments = params["arguments"] as? [String: Any] else {
                    throw ProtocolFailure.invalid
                }
                let call = try LifecycleCall(operation: name, arguments: arguments)
                guard sequence < 1028, wl_gate_host_current(gate, socket, hostPID, hostVersion) else {
                    throw ProtocolFailure.identity
                }
                var frame = call.fields
                frame["v"] = Wire.version
                frame["type"] = "call"
                frame["seq"] = sequence
                try writeFrame(socket, frame)
                pending = (id, sequence, now() + 120)
                sequence += 1
            } catch ProtocolFailure.invalid {
                try rpcError(id, code: -32602, message: "Invalid lifecycle arguments")
            }
        default:
            try rpcError(id, code: -32601, message: "Method unavailable")
        }
    }

    private static let tools: [[String: Any]] = [
        ["name": "worker_done", "description": "Report this worker's final outcome. Inspect the returned lifecycle receipt; a rejected report is not success.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128],
            "outcome": ["type": "string", "enum": ["succeeded", "failed"]],
            "body": ["type": "string", "minLength": 1, "maxLength": Wire.bodyLimit]],
            "required": ["requestId", "outcome", "body"], "additionalProperties": false],
         "annotations": ["readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false]],
        ["name": "receipt", "description": "Read the saved receipt for this worker's own request. Pending or absent is not lifecycle success.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128]],
            "required": ["requestId"], "additionalProperties": false],
         "annotations": ["readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false]],
        ["name": "heartbeat", "description": "Record this worker's heartbeat. It does not complete work or extend authority; inspect the host result before issuing another request.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128]],
            "required": ["requestId"], "additionalProperties": false],
         "annotations": ["readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false]],
        ["name": "check", "description": "Consume and acknowledge this dispatch's mailbox. Optionally wait up to 60 seconds; an empty or timed-out result is not completion.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128],
            "waitMs": ["type": "integer", "minimum": 0, "maximum": Wire.waitLimit]],
            "required": ["requestId"], "additionalProperties": false],
         "annotations": ["readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false]],
        ["name": "ask", "description": "Save a question for this dispatch's owning coordinator and return its questionId without waiting. The question must be nonblank and at most 32768 UTF-8 bytes.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128],
            "question": ["type": "string", "minLength": 1, "maxLength": Wire.bodyLimit]],
            "required": ["requestId", "question"], "additionalProperties": false],
         "annotations": ["readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false]],
        ["name": "ask_resume", "description": "Consume the answer to this dispatch's saved question. Optionally wait up to 60 seconds; timeout does not cancel the question.",
         "inputSchema": ["type": "object", "properties": [
            "requestId": ["type": "string", "minLength": 1, "maxLength": 128],
            "questionId": ["type": "string", "minLength": 1, "maxLength": 128],
            "waitMs": ["type": "integer", "minimum": 0, "maximum": Wire.waitLimit]],
            "required": ["requestId", "questionId"], "additionalProperties": false],
         "annotations": ["readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false]],
    ]
}

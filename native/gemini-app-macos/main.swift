import AppKit
import ApplicationServices
import CryptoKit
import Darwin
import Foundation

typealias JSON = [String: Any]
struct Refusal: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

func digest(_ parts: String...) -> String {
    SHA256.hash(data: Data(parts.joined(separator: "\0").utf8))
        .map { String(format: "%02x", $0) }.joined()
}

func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
}

func string(_ node: AXUIElement, _ key: String) -> String {
    attribute(node, key) as? String ?? ""
}

func children(_ node: AXUIElement) -> [AXUIElement] {
    attribute(node, "AXChildren") as? [AXUIElement] ?? []
}

func descendants(_ root: AXUIElement) throws -> [AXUIElement] {
    var nodes = [root]
    var index = 0
    while index < nodes.count {
        guard nodes.count <= 2000 else { throw Refusal("Gemini window is too complex. Open a fresh Task.") }
        nodes.append(contentsOf: children(nodes[index]))
        index += 1
    }
    return nodes
}

func only<T>(_ items: [T]) -> T? { items.count == 1 ? items.first : nil }
func identifier(_ node: AXUIElement) -> String { string(node, "AXIdentifier") }
func selected(_ node: AXUIElement) -> Bool {
    if (attribute(node, "AXSelected") as? Bool) == true ||
        (attribute(node, "AXValue") as? Bool) == true { return true }
    if let n = attribute(node, "AXSelected") as? NSNumber, n.intValue == 1 { return true }
    if let n = attribute(node, "AXValue") as? NSNumber, n.intValue == 1 { return true }
    return false
}
func rowSelected(_ node: AXUIElement) -> Bool {
    if selected(node) { return true }
    if let parent = attribute(node, "AXParent"), CFGetTypeID(parent) == AXUIElementGetTypeID() {
        let p = parent as! AXUIElement
        if selected(p) { return true }
        if let grand = attribute(p, "AXParent"), CFGetTypeID(grand) == AXUIElementGetTypeID() {
            if selected(grand as! AXUIElement) { return true }
        }
    }
    return false
}

func accessibilityTrustedSettled() -> Bool {
    let deadline = ProcessInfo.processInfo.systemUptime + 1.5
    while true {
        if AXIsProcessTrusted() { return true }
        if ProcessInfo.processInfo.systemUptime >= deadline { return false }
        Thread.sleep(forTimeInterval: 0.1)
    }
}

// Read only the sidebar selection and the current Tasks pane. Never activate, change
// conversations, type global keys, touch the clipboard or press approval buttons.
struct Pane {
    let window: AXUIElement
    let conversation: String?
    let foreground: Bool
    let items: [AXUIElement]

    init(requireModeToggle: Bool = true) throws {
        guard accessibilityTrustedSettled() else {
            throw Refusal("Allow Orca in System Settings → Privacy & Security → Accessibility, then retry.")
        }
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.GeminiMacOS")
        guard let app = only(apps), !app.isTerminated else {
            throw Refusal("Open Gemini, sign in, prepare one Tasks window, then return to Orca.")
        }
        foreground = app.isActive
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 1)
        guard let windows = attribute(root, "AXWindows") as? [AXUIElement],
              let main = only(windows.filter({ string($0, "AXSubrole") == "AXStandardWindow" })),
              (attribute(main, "AXMinimized") as? Bool) == false,
              let split = only(try descendants(main).filter({ string($0, "AXRole") == "AXSplitGroup" })),
              let sidebar = children(split).first, let content = children(split).last,
              !CFEqual(sidebar, content) else {
            throw Refusal("Show the Gemini Tasks sidebar in a single unminimized window.")
        }
        let rows = try descendants(sidebar).filter { identifier($0).hasPrefix("sidebar.conversation.") }
        let active = rows.filter(rowSelected)
        guard active.count <= 1 else { throw Refusal("Ambiguous Gemini conversation.") }
        window = main
        conversation = active.first.map { digest(identifier($0)) }
        let nodes = try descendants(content)
        let modes = nodes.filter { identifier($0) == "chat-input-mode-assign" }
        if requireModeToggle || !modes.isEmpty {
            guard let mode = only(modes), selected(mode) else {
                throw Refusal("Select Tasks in Gemini before sending.")
            }
        }
        items = nodes
    }

    var lines: [String] {
        items.filter { string($0, "AXRole") == "AXStaticText" }
            .flatMap { node -> [String] in
                let raw = string(node, "AXValue")
                let text = raw.isEmpty ? string(node, "AXTitle") : raw
                return text.components(separatedBy: .newlines)
            }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    }

    func button(_ id: String) -> AXUIElement? {
        only(items.filter { identifier($0) == id && string($0, "AXRole") == "AXButton" })
    }

    var busy: Bool { items.contains { identifier($0) == "stop_button" } }
    var waiting: Bool {
        items.contains {
            identifier($0).hasPrefix("tab_stop_Allow") ||
                ["Allow", "允许", "Allow once", "允许一次"].contains(string($0, "AXTitle"))
        }
    }

    func composer(_ previous: Receipt?) throws -> AXUIElement {
        guard !foreground, !busy, !waiting,
              !items.contains(where: {
                  let id = identifier($0).lowercased()
                  return id.contains("attachment") || id.contains("folder-chip") || id.contains("file-chip")
              }),
              let field = only(items.filter({ string($0, "AXRole") == "AXTextArea" })) else {
            throw Refusal("Prepare an idle, text-only Gemini Task without folders or pending approvals.")
        }
        if let prior = previous {
            guard prior.phase == "complete", let binding = prior.conversation,
                  conversation == binding, lines.contains(prior.end) else {
                throw Refusal("Reopen the original Gemini Task and confirm its previous result.")
            }
        } else if conversation != nil || busy || lines.contains(where: { $0.contains("ORCA-") }) {
            throw Refusal("Prepare a new blank Gemini Task for this chat.")
        }
        return field
    }
}

struct Receipt: Codable {
    let session: String
    let turn: String
    let attempt: String
    let fingerprint: String
    let tag: String
    var phase = "prepared"
    var conversation: String?
    var reply: String?

    var begin: String { "ORCA-BEGIN-\(tag)" }
    var end: String { "ORCA-END-\(tag)" }

    func response(_ lines: [String]) -> String? {
        if let start = only(lines.indices.filter({ lines[$0] == begin })),
           let finish = only(lines.indices.filter({ lines[$0] == end })),
           start + 1 < finish {
            let text = lines[(start + 1)..<finish].joined(separator: "\n")
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.utf8.count <= 64000 else { return nil }
            return text
        }
        guard let start = only(lines.indices.filter({ lines[$0].contains(begin) && !lines[$0].contains(end) })),
              let finish = only(lines.indices.filter({ lines[$0].contains(end) && !lines[$0].contains(begin) })),
              start < finish else { return nil }
        var body: [String] = []
        if let r = lines[start].range(of: begin) {
            let tail = String(lines[start][r.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !tail.isEmpty { body.append(tail) }
        }
        if start + 1 < finish {
            body.append(contentsOf: lines[(start + 1)..<finish])
        }
        if let r = lines[finish].range(of: end) {
            let head = String(lines[finish][..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !head.isEmpty { body.append(head) }
        }
        let text = body.joined(separator: "\n")
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              text.utf8.count <= 64000 else { return nil }
        return text
    }
}

func load(_ url: URL) throws -> Receipt? {
    do { return try JSONDecoder().decode(Receipt.self, from: Data(contentsOf: url)) }
    catch CocoaError.fileReadNoSuchFile { return nil }
}

func save(_ receipt: Receipt, _ url: URL) throws {
    try JSONEncoder().encode(receipt).write(to: url, options: .atomic)
}

final class Bridge {
    let directory: URL
    let session: String
    private let lock = NSLock()
    private var pending = false
    private var stopping = false

    init(_ folder: String, _ chat: String) {
        directory = URL(fileURLWithPath: folder, isDirectory: true)
        session = digest(chat)
    }

    func write(_ data: JSON) {
        lock.lock()
        defer { lock.unlock() }
        guard let line = try? JSONSerialization.data(withJSONObject: data) else { return }
        FileHandle.standardOutput.write(line + Data([10]))
    }

    func result(_ id: Any, _ value: JSON) {
        write(["jsonrpc": "2.0", "id": id, "result": value])
    }

    func error(_ id: Any, _ message: String) {
        write(["jsonrpc": "2.0", "id": id, "error": ["code": -32001, "message": message]])
    }

    func chunk(_ text: String, _ turn: String, status: Bool = false) {
        let meta = ["promptId": turn, "requestId": turn]
        let update: JSON = [
            "sessionUpdate": status ? "agent_thought_chunk" : "agent_message_chunk",
            "content": ["type": "text", "text": text],
            "_meta": meta
        ]
        write(["jsonrpc": "2.0", "method": "session/update",
               "params": ["sessionId": session, "update": update, "_meta": meta]])
    }

    var cancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopping
    }

    func perform(_ params: JSON, turn: String) throws -> String? {
        guard let blocks = params["prompt"] as? [JSON], let block = only(blocks),
              block["type"] as? String == "text", let text = block["text"] as? String,
              !text.isEmpty, text.utf16.count <= 64000 else {
            throw Refusal("Send one plain text prompt to Gemini App.")
        }
        let key: String
        let attempt: String
        if let meta = block["_meta"] as? JSON {
            guard let run = meta["run"] as? String, let task = meta["task"] as? String,
                  let dispatch = meta["attempt"] as? String else { throw Refusal("Missing task identity.") }
            key = digest("worker", run, task)
            attempt = digest(dispatch)
        } else {
            key = digest("chat", session, turn)
            attempt = digest(turn)
        }
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true,
                               attributes: [.posixPermissions: 0o700])
        let path = fm.homeDirectoryForCurrentUser.appendingPathComponent(".orca-gemini-app.lock")
        let fd = open(path.path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw Refusal("Cannot reserve Gemini App.") }
        defer { close(fd) }
        guard lockf(fd, F_TLOCK, 0) == 0 else { throw Refusal("Another Gemini App task is running.") }
        let file = directory.appendingPathComponent(key + ".json")
        let binding = directory.appendingPathComponent("chat-" + session + ".json")
        var receipt: Receipt
        if let prior = try load(file) {
            guard prior.session == session, prior.attempt == attempt, prior.turn == digest(turn),
                  prior.fingerprint == digest(text) else {
                throw Refusal("Another attempt owns this task. Check its original chat before retrying.")
            }
            if prior.phase == "complete", let reply = prior.reply { return reply }
            guard prior.phase == "sent" else {
                throw Refusal("Delivery is uncertain. Inspect Gemini App before starting a new task.")
            }
            receipt = prior
        } else {
            let previous = try load(binding)
            let pane = try Pane(requireModeToggle: previous == nil)
            let field = try pane.composer(previous)
            let expected = previous == nil ? "Orca" : ""
            guard attribute(field, "AXValue") as? String == expected else {
                throw Refusal("In a blank Tasks composer type Orca without sending. Leave follow-ups empty.")
            }
            receipt = Receipt(session: session, turn: digest(turn), attempt: attempt,
                              fingerprint: digest(text), tag: UUID().uuidString,
                              conversation: pane.conversation)
            let prompt = text + "\n\nReturn the final answer as plain text. Start with \(receipt.begin) " +
                "and finish with \(receipt.end), each on its own line. Include source links when relevant."
            if cancelled { return nil }
            // Write ahead of every side effect. A crash between press and ack must never replay the click.
            try save(receipt, file)
            try save(receipt, binding)
            guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, prompt as CFString) == .success
                else { throw Refusal("Gemini App did not accept the draft. Check Accessibility.") }
            Thread.sleep(forTimeInterval: 0.2)
            let ready = try Pane(requireModeToggle: previous == nil)
            guard CFEqual(pane.window, ready.window), let send = ready.button("send_button"),
                  CFEqual(try ready.composer(previous), field), string(field, "AXValue") == prompt,
                  !cancelled, AXUIElementPerformAction(send, "AXPress" as CFString) == .success else {
                throw Refusal("Send not confirmed. Inspect the Gemini draft. Orca will not press again.")
            }
            receipt.phase = "sent"
            try save(receipt, file)
            try save(receipt, binding)
        }
        var waiting = false
        var stopSent = false
        var stopAt = 0.0
        let deadline = ProcessInfo.processInfo.systemUptime + 1800
        while ProcessInfo.processInfo.systemUptime < deadline {
            Thread.sleep(forTimeInterval: 1)
            let pane = try Pane(requireModeToggle: false)
            if let selected = receipt.conversation, selected != pane.conversation {
                throw Refusal("Task selection changed. Reopen the bound Gemini Task to inspect it.")
            }
            let lines = pane.lines
            let marked = lines.contains { $0.contains(receipt.tag) }
            if receipt.conversation == nil && marked, let selected = pane.conversation {
                receipt.conversation = selected
                try save(receipt, file)
                try save(receipt, binding)
            }
            if pane.waiting && !waiting {
                chunk("Gemini needs your approval. Review it in Gemini App.", turn, status: true)
            }
            waiting = pane.waiting
            if cancelled {
                if stopSent {
                    if !pane.busy && !waiting && marked {
                        receipt.phase = "cancelled"
                        try save(receipt, file)
                        try save(receipt, binding)
                        return nil
                    }
                    if ProcessInfo.processInfo.systemUptime < stopAt { continue }
                }
                // An old tag elsewhere in the same Task is insufficient. Require our
                // outgoing instruction to be the last visible text, including at press.
                guard !stopSent, !pane.foreground, !waiting, receipt.conversation != nil,
                      let tail = lines.last(where: { !$0.isEmpty }),
                      tail.contains(receipt.begin), tail.contains(receipt.end),
                      let stop = pane.button("stop_button") else {
                    throw Refusal("Cannot identify the running turn. Check Gemini App to stop it.")
                }
                receipt.phase = "stopping"
                try save(receipt, file)
                try save(receipt, binding)
                let current = try Pane(requireModeToggle: false)
                guard !current.foreground, !current.waiting, CFEqual(pane.window, current.window),
                      current.conversation == receipt.conversation,
                      current.lines.last(where: { !$0.isEmpty }) == tail,
                      let target = current.button("stop_button"), CFEqual(target, stop),
                      AXUIElementPerformAction(target, "AXPress" as CFString) == .success else {
                    throw Refusal("Cancellation unconfirmed. Check Gemini App.")
                }
                stopSent = true
                stopAt = ProcessInfo.processInfo.systemUptime + 5
                continue
            }
            if !waiting, receipt.conversation != nil, let reply = receipt.response(lines) {
                receipt.phase = "complete"
                receipt.reply = reply
                try save(receipt, file)
                try save(receipt, binding)
                return reply
            }
        }
        throw Refusal("Timed out. Check the original Gemini Task. It may still be running.")
    }

    func receive(_ request: JSON) {
        let params = request["params"] as? JSON ?? [:]
        let matches = params["sessionId"] as? String == session
        let method = request["method"] as? String
        if method == "session/cancel" && matches {
            lock.lock()
            stopping = pending
            lock.unlock()
            return
        }
        guard let id = request["id"] else { return }
        switch method {
        case "initialize":
            result(id, ["protocolVersion": 1, "agentCapabilities": ["loadSession": true],
                        "authMethods": [] as [JSON]])
        case "session/new":
            result(id, ["sessionId": session])
        case "session/load" where matches:
            result(id, [:])
        case "session/prompt" where matches:
            guard let meta = params["_meta"] as? JSON, let turn = meta["promptId"] as? String,
                  !turn.isEmpty else { return error(id, "Missing Orca turn identity.") }
            lock.lock()
            guard !pending else { lock.unlock(); return error(id, "Gemini App is busy.") }
            pending = true
            stopping = false
            lock.unlock()
            DispatchQueue.global().async {
                let outcome = Result { try self.perform(params, turn: turn) }
                self.lock.lock()
                self.pending = false
                self.lock.unlock()
                switch outcome {
                case .success(let reply):
                    if let reply = reply { self.chunk(reply, turn) }
                    self.result(id, ["stopReason": reply == nil ? "cancelled" : "end_turn"])
                case .failure(let failure):
                    self.error(id, (failure as? Refusal)?.message ?? "Cannot confirm Gemini App task state.")
                }
            }
        default:
            error(id, "Unsupported Gemini App request or session.")
        }
    }
}

umask(0o077)
guard CommandLine.arguments.count == 3 else { exit(64) }
let bridge = Bridge(CommandLine.arguments[1], CommandLine.arguments[2])
while let line = readLine() {
    guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? JSON else { continue }
    bridge.receive(request)
}

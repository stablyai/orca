import Foundation

@main
struct ProtocolTests {
    static func rejects(_ operation: () throws -> Void) {
        do { try operation(); fatalError("invalid input accepted") } catch {}
    }

    static func bidirectionalCalls() throws {
        let maximumQuestion = String(repeating: "é", count: Wire.bodyLimit / 2)
        let cases: [(String, [String: Any])] = [
            ("heartbeat", ["requestId": "heartbeat-1"]),
            ("check", ["requestId": "check-1"]),
            ("check", ["requestId": "check-2", "waitMs": 0]),
            ("check", ["requestId": "check-3", "waitMs": Wire.waitLimit]),
            ("ask", ["requestId": "ask-1", "question": "What should I do?"]),
            ("ask", ["requestId": "ask-2", "question": maximumQuestion]),
            ("ask_resume", ["requestId": "resume-1", "questionId": "question-1"]),
            ("ask_resume", ["requestId": "resume-2", "questionId": "question-1", "waitMs": 0]),
            ("ask_resume", ["requestId": "resume-3", "questionId": String(repeating: "q", count: 128), "waitMs": Wire.waitLimit]),
        ]
        for (operation, arguments) in cases {
            let call = try LifecycleCall(operation: operation, arguments: arguments)
            var expected = arguments
            expected["operation"] = operation
            let encoded = try Wire.encode(call.fields)
            let expectedEncoded = try Wire.encode(expected)
            precondition(encoded == expectedEncoded && encoded.count <= Wire.frameLimit)
            // Validate the real JSON representation as well as native Swift values.
            let decoded = try Wire.decode(Wire.encode(arguments))
            let roundtrip = try LifecycleCall(operation: operation, arguments: decoded)
            let roundtripEncoded = try Wire.encode(roundtrip.fields)
            precondition(roundtripEncoded == encoded)
            for field in ["from", "to", "run", "dispatchId", "terminal", "payload", "method"] {
                rejects { _ = try LifecycleCall(operation: operation, arguments: arguments.merging([field: "caller-value"]) { _, new in new }) }
            }
            rejects { _ = try LifecycleCall(operation: operation, arguments: arguments.filter { $0.key != "requestId" }) }
        }
        for operation in ["check", "ask_resume"] {
            let base: [String: Any] = operation == "check" ? ["requestId": "r"] : ["requestId": "r", "questionId": "q"]
            let omitted = try LifecycleCall(operation: operation, arguments: base)
            precondition(omitted.waitMS == nil && omitted.fields["waitMs"] == nil)
            let invalidWaits: [Any] = [-1, Wire.waitLimit + 1, 0.5, true, "0", NSNull()]
            for value in invalidWaits {
                rejects { _ = try LifecycleCall(operation: operation, arguments: base.merging(["waitMs": value]) { _, new in new }) }
            }
            rejects { _ = try LifecycleCall(operation: operation, arguments: base.merging(["question": "unexpected"]) { _, new in new }) }
        }
        let invalidQuestions: [Any] = ["", " \n\t", maximumQuestion + "x", 123, NSNull()]
        for question in invalidQuestions {
            rejects { _ = try LifecycleCall(operation: "ask", arguments: ["requestId": "r", "question": question]) }
        }
        let invalidQuestionIDs: [Any] = ["", "question\nnext", "é", String(repeating: "q", count: 129), 123, NSNull()]
        for questionID in invalidQuestionIDs {
            rejects { _ = try LifecycleCall(operation: "ask_resume", arguments: ["requestId": "r", "questionId": questionID]) }
        }
        rejects { _ = try LifecycleCall(operation: "ask_resume", arguments: ["requestId": "r"]) }
        rejects { _ = try LifecycleCall(operation: "ask", arguments: ["requestId": "r"]) }
        rejects { _ = try LifecycleCall(operation: "ask", arguments: ["requestId": "r", "question": "q", "waitMs": 0]) }
        rejects { _ = try LifecycleCall(operation: "heartbeat", arguments: ["requestId": "r", "waitMs": 0]) }
        rejects { _ = try LifecycleCall(operation: "check", arguments: ["requestId": "r", "questionId": "q"]) }
        rejects { _ = try LifecycleCall(operation: "receipt", arguments: ["requestId": "r", "waitMs": 0]) }
        rejects { _ = try LifecycleCall(operation: "reply", arguments: ["requestId": "r", "questionId": "q", "body": "answer"]) }
    }

    static func main() throws {
        try bidirectionalCalls()
        let identifierPattern = try NSRegularExpression(pattern: Wire.identifierSchema["pattern"] as! String)
        for value in ["task 1", "task\n", "task\r", "é"] {
            precondition(identifierPattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) == nil)
            rejects { _ = try Wire.identifier(value) }
        }
        let schemaID = "task-1"
        precondition(identifierPattern.firstMatch(in: schemaID, range: NSRange(schemaID.startIndex..., in: schemaID)) != nil)
        precondition(Wire.cancels(["requestId": 10], pendingID: 10))
        precondition(Wire.cancels(["requestId": "10", "reason": "cancel"], pendingID: "10"))
        precondition(!Wire.cancels(["requestId": "10"], pendingID: 10))
        precondition(!Wire.cancels(["requestId": 10], pendingID: "10"))
        precondition(!Wire.cancels(["requestId": 10], pendingID: nil))
        precondition(!Wire.cancels(["requestId": 10], pendingID: 11))
        for malformed: Any in [NSNull(), [:], ["requestId": true], ["requestId": 10.5],
                               ["requestId": -1], ["requestId": 10, "reason": false],
                               ["requestId": 10, "extra": 1], ["requestId": 10, "_meta": false]] {
            precondition(!Wire.cancels(malformed, pendingID: 10))
        }
        rejects { _ = try Wire.decode(Data(#"{"v":1,"v":2}"#.utf8)) }
        rejects { _ = try Wire.decode(Data(#"{"v":1,"\u0076":2}"#.utf8)) }
        rejects { _ = try Wire.decode(Data(#"{"result":{"ok":true,"ok":false}}"#.utf8)) }
        rejects { _ = try Wire.decode(Data(#"{"v":1} {"v":2}"#.utf8)) }
        rejects { _ = try Wire.decode(Data("{\"x\":".utf8) + Data(repeating: 91, count: 18) + Data("0".utf8) + Data(repeating: 93, count: 18) + Data("}".utf8)) }
        rejects { _ = try Wire.integer(true) }
        rejects { _ = try Wire.boolean(1) }
        let shellMode = try AnchorMode("shell"), loginMode = try AnchorMode("login")
        precondition(shellMode.native == WL_ANCHOR_SHELL && loginMode.native == WL_ANCHOR_LOGIN)
        rejects { _ = try AnchorMode(nil) }
        rejects { _ = try AnchorMode("automatic") }
        rejects { _ = try AnchorMode(true) }
        rejects { _ = try AnchorMode(1) }
        rejects { _ = try Wire.identifier("request\nnext") }
        rejects { _ = try Wire.identifier(String(repeating: "x", count: 129)) }
        let valid: [String: Any] = ["requestId": "request-1", "outcome": "succeeded", "body": "done"]
        let call = try LifecycleCall(operation: "worker_done", arguments: valid)
        precondition(call.requestID == "request-1" && call.outcome == "succeeded" && call.body == "done")
        rejects { _ = try LifecycleCall(operation: "worker_done", arguments: valid.merging(["from": "owner"]) { _, new in new }) }
        rejects { _ = try LifecycleCall(operation: "worker_done", arguments: ["requestId": "r", "body": "done"]) }
        rejects { _ = try LifecycleCall(operation: "worker_done", arguments: valid.merging(["body": " \n\t"]) { _, new in new }) }
        rejects { _ = try LifecycleCall(operation: "worker_done", arguments: valid.merging(["body": String(repeating: "é", count: Wire.bodyLimit / 2 + 1)]) { _, new in new }) }
        rejects { _ = try LifecycleCall(operation: "receipt", arguments: valid) }
        rejects { _ = try LifecycleCall(operation: "shell", arguments: ["requestId": "r"]) }
        let receipt = try LifecycleCall(operation: "receipt", arguments: ["requestId": "r"])
        precondition(receipt.body == nil)
        let maximumBody = String(repeating: "x", count: Wire.bodyLimit)
        let maximumID = String(repeating: "\"", count: 128)
        let reportResult: [String: Any] = ["ok": true, "receipt": ["body": maximumBody]]
        let reportReply = try Wire.encode(Wire.mcpToolReply(id: maximumID, result: reportResult))
        precondition(reportReply.count < Wire.bodyLimit + 1024)
        let decodedReply = try Wire.decode(reportReply)
        let mcpResult = decodedReply["result"] as! [String: Any]
        precondition((mcpResult["structuredContent"] as! [String: Any])["receipt"] is [String: Any])
        precondition((mcpResult["content"] as! [[String: Any]])[0]["text"] as! String != maximumBody)
        let slashBody = String(repeating: "/", count: Wire.bodyLimit)
        let slashResult: [String: Any] = ["ok": true, "receipt": ["body": slashBody]]
        let slashReply = try Wire.encode(Wire.mcpToolReply(id: maximumID, result: slashResult))
        precondition(slashReply.count < Wire.bodyLimit + 1024)
        let slashDecoded = try Wire.decode(slashReply)["result"] as! [String: Any]
        let slashStructured = slashDecoded["structuredContent"] as! [String: Any]
        precondition((slashStructured["receipt"] as! [String: Any])["body"] as! String == slashBody)
        let baseResultSize = try JSONSerialization.data(withJSONObject: ["ok": false, "body": ""]).count
        let boundedResult: [String: Any] = ["ok": false, "body": String(repeating: "a", count: Wire.resultLimit - baseResultSize)]
        let boundedReply = try Wire.encode(Wire.mcpToolReply(id: maximumID, result: boundedResult))
        precondition(boundedReply.count <= Wire.frameLimit)
        let slashBoundary: [String: Any] = ["ok": false, "body": String(repeating: "/", count: Wire.resultLimit - baseResultSize)]
        let slashBoundaryReply = try Wire.encode(Wire.mcpToolReply(id: maximumID, result: slashBoundary))
        precondition(slashBoundaryReply.count <= Wire.frameLimit)
        rejects { _ = try Wire.mcpToolReply(id: "r", result: ["ok": true, "body": String(repeating: "a", count: Wire.resultLimit)]) }
        rejects { _ = try Wire.mcpToolReply(id: "r", result: ["ok": "true"]) }
        let client = String(repeating: "a", count: 64), server = String(repeating: "b", count: 64)
        let echo = handshakeFrame("echo", 2, client, server)
        precondition(Wire.version == 2 && echo["v"] as? Int == Wire.version)
        _ = try handshake(echo, type: "echo", sequence: 2, client: client, server: server)
        for incompatible in [1, 3] {
            rejects { _ = try handshake(echo.merging(["v": incompatible]) { _, new in new }, type: "echo", sequence: 2, client: client, server: server) }
        }
        rejects { _ = try handshake(echo, type: "echo", sequence: 2, client: client, server: client) }
        rejects { _ = try handshake(echo, type: "ready", sequence: 3, client: client, server: server) }
        rejects { _ = try handshake(echo.merging(["authority": true]) { _, new in new }, type: "echo", sequence: 2, client: client, server: server) }
        let frames = Lines()
        try frames.append(Data(#"{"v":1}"#.utf8))
        let incomplete = try frames.take()
        precondition(incomplete == nil)
        try frames.append(Data([10]))
        let complete = try Wire.integer(frames.take()?["v"])
        precondition(complete == 1)
        let pipelined = Lines()
        try pipelined.append(Data("{\"v\":1}\n{\"v\":2}\n".utf8))
        rejects { _ = try pipelined.take(exclusive: true) }
        let overlong = Lines()
        rejects { try overlong.append(Data(repeating: 65, count: Wire.frameLimit + 1)) }
        let boundary = Data(("{\"body\":\"" + String(repeating: "a", count: 65_524) + "\"}").utf8)
        precondition(boundary.count == 65_535)
        let coalesced = Lines()
        try coalesced.append(boundary.prefix(65_530))
        try coalesced.append(boundary.suffix(5) + Data("\n{\"v\":2}\n".utf8))
        let first = try coalesced.take()
        let second = try coalesced.take()
        precondition((first?["body"] as? String)?.utf8.count == 65_524 && second?["v"] as? Int == 2)
        let oversizedSuffix = Lines()
        rejects { try oversizedSuffix.append(Data("{\"v\":1}\n".utf8) + Data(repeating: 65, count: 65_537)) }
        let exclusiveBoundary = Lines()
        try exclusiveBoundary.append(boundary + Data("\n{\"v\":2}\n".utf8))
        rejects { _ = try exclusiveBoundary.take(exclusive: true) }
        print("protocol invariants passed")
    }
}

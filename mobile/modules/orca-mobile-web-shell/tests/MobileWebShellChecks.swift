import Foundation

// Everything the shell decides before WebKit is involved: the session id it will accept, the
// requests it will answer, the map it builds from a manifest, and the policy header. Compiled and
// run without a device:
//
//   swiftc -O -o /tmp/mobile-web-shell-checks \
//     ios/MobileWebShellOrigin.swift ios/MobileWebShellGeneration.swift ios/MobileWebShellCsp.swift \
//     ios/MobileWebShellLoadState.swift ios/MobileWebShellResponseHeaders.swift \
//     ios/MobileWebShellBridge.swift ios/MobileWebShellAppliedProps.swift \
//     ios/MobileWebShellNavigationPolicy.swift ios/MobileWebShellChatVisualFrame.swift \
//     ios/MobileWebShellKeyboardWarmup.swift ios/MobileWebShellDocumentPreviewPolicy.swift \
//     tests/MobileWebShellChecks.swift && /tmp/mobile-web-shell-checks
@main struct MobileWebShellChecks {
  static func manifest(
    schemaVersion: Int = 1,
    entrypoint: String = "index.html",
    assets: [[String: Any]] = [
      ["path": "index.html", "contentType": "text/html; charset=utf-8"],
      ["path": "assets/aa.js", "contentType": "text/javascript; charset=utf-8"],
      ["path": "assets/bb.png", "contentType": "image/png"]
    ]
  ) -> Data {
    let root: [String: Any] = [
      "schemaVersion": schemaVersion,
      "entrypoint": entrypoint,
      "assets": assets
    ]
    return try! JSONSerialization.data(withJSONObject: root)
  }

  static func generation(_ data: Data) -> MobileWebShellGeneration? {
    try? MobileWebShellGeneration.make(
      manifestData: data,
      directory: URL(fileURLWithPath: "/tmp/generation", isDirectory: true)
    )
  }


  static func checkGenerationMap() {
    guard let built = generation(manifest()) else { preconditionFailure("manifest rejected") }
    // Only / may serve document bytes with CSP; no entrypoint alias.
    precondition(built.entries["/index.html"] == nil)

    // The entrypoint must be one of the assets, or "/" would map to a file nobody declared.
    precondition(generation(manifest(assets: [
      ["path": "assets/aa.js", "contentType": "text/javascript; charset=utf-8"]
    ])) == nil)
    precondition(generation(manifest(assets: [
      ["path": "index.html", "contentType": "text/html; charset=utf-8"],
      ["path": "../escape.js", "contentType": "text/javascript; charset=utf-8"]
    ])) == nil)
    precondition(generation(manifest(assets: [
      ["path": "index.html", "contentType": "text/html; charset=utf-8"],
      ["path": "assets/aa.js", "contentType": "text/javascript\r\nX-Injected: 1"]
    ])) == nil)
    // NSNumber bridges JSON true and 1.0 to Int; neither satisfies the integer-1 contract.
    precondition(generation(Data(#"{"schemaVersion":true,"entrypoint":"index.html","assets":[{"path":"index.html","contentType":"text/html"}]}"#.utf8)) == nil)
    precondition(generation(Data(#"{"schemaVersion":1.0,"entrypoint":"index.html","assets":[{"path":"index.html","contentType":"text/html"}]}"#.utf8)) == nil)
  }


  static func checkLoadStateMachine() {
    // replaceState rewrites the URL before finish; readiness must depend on commit state.
    let unseated = MobileWebShellLoadStateMachine()
    _ = unseated.started()
    precondition(unseated.finished() == nil)
    unseated.committed()
    precondition(unseated.finished()?.state == "ready")

    // A rule list compiles asynchronously, so it can fail after the generation was already refused.
    let refused = MobileWebShellLoadStateMachine()
    precondition(refused.failed(.generationUnreadable)?.reason == "generation-unreadable")
    precondition(refused.failed(.isolationUnavailable) == nil)
    precondition(refused.failed(.renderProcessGone) == nil)
    precondition(refused.started() == nil)

    refused.reset()
    precondition(refused.failed(.generationUnreadable)?.reason == "generation-unreadable")

    // A document is heard only between its own commit and the end of that load.
    let arming = MobileWebShellLoadStateMachine()
    _ = arming.started()
    // The previous document is alive and same-origin until the next one commits.
    precondition(!arming.hasCommittedDocument)
    arming.committed()
    precondition(arming.hasCommittedDocument)

    // A new prop triple: the committed document is the one being replaced.
    arming.reset()
    precondition(!arming.hasCommittedDocument)
    arming.committed()
    arming.documentEnded()
    precondition(!arming.hasCommittedDocument)

    // A failure ends the document, and nothing after it re-arms: a retry is a remount.
    arming.committed()
    _ = arming.failed(.renderProcessGone)
    precondition(!arming.hasCommittedDocument)
    arming.committed()
    precondition(!arming.hasCommittedDocument)
  }



  static func checkKeyboardWarmup() {
    // Happy path: waits while native text input is active, then settles once for 0.3s and reuses readiness without re-checking text input.
    let happy = MobileWebShellKeyboardWarmupState()
    var happyAttempts = 0
    var happyTextInputChecks = 0
    func checkTextInput(_ active: Bool) -> Bool {
      happyTextInputChecks += 1
      return active
    }
    precondition(happy.prepare(now: 10.0, hasActiveTextInput: checkTextInput(true)) {
      happyAttempts += 1
      return true
    } == .waitingForTextInput)
    precondition(happyAttempts == 0)
    precondition(happyTextInputChecks == 1)

    precondition(happy.prepare(now: 10.0, hasActiveTextInput: checkTextInput(false)) {
      happyAttempts += 1
      return true
    } == .ready(after: 0.3))
    precondition(happyAttempts == 1)
    precondition(happyTextInputChecks == 2)

    if case .ready(let remaining) = happy.prepare(now: 10.1, hasActiveTextInput: checkTextInput(false), attemptFocus: {
      happyAttempts += 1
      return true
    }) {
      precondition(abs(remaining - 0.2) < 0.0001)
    } else {
      preconditionFailure("expected remaining settle delay")
    }
    precondition(happyAttempts == 1)
    precondition(happyTextInputChecks == 2)
    precondition(happy.prepare(now: 10.5, hasActiveTextInput: checkTextInput(false)) {
      happyAttempts += 1
      return true
    } == .ready(after: 0))
    precondition(happyAttempts == 1)
    precondition(happyTextInputChecks == 2)

    // Responder refusal path: becomeFirstResponder() == false proceeds with zero delay and skips scene walk on later loads.
    let refused = MobileWebShellKeyboardWarmupState()
    var refusedAttempts = 0
    var refusedTextInputChecks = 0
    func checkRefusedTextInput() -> Bool {
      refusedTextInputChecks += 1
      return false
    }
    precondition(refused.prepare(now: 20.0, hasActiveTextInput: checkRefusedTextInput()) {
      refusedAttempts += 1
      return false
    } == .ready(after: 0))
    precondition(refusedAttempts == 1)
    precondition(refusedTextInputChecks == 1)
    precondition(refused.prepare(now: 20.1, hasActiveTextInput: checkRefusedTextInput()) {
      refusedAttempts += 1
      return false
    } == .ready(after: 0))
    precondition(refusedAttempts == 1)
    precondition(refusedTextInputChecks == 1)
  }


  static func checkDocumentPreviewPolicy() {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appendingPathComponent("orca-doc-policy-\(UUID().uuidString)", isDirectory: true)
    let caches = root.appendingPathComponent("Caches", isDirectory: true)
    let docRun = caches.appendingPathComponent("orca-document/run-1", isDirectory: true)
    let pdfRun = caches.appendingPathComponent("orca-pdf/run-1", isDirectory: true)
    let sibling = caches.appendingPathComponent("orca-document-evil/run-1", isDirectory: true)
    let outside = root.appendingPathComponent("secret.docx", isDirectory: false)
    defer { try? fm.removeItem(at: root) }

    try! fm.createDirectory(at: docRun, withIntermediateDirectories: true)
    try! fm.createDirectory(at: pdfRun, withIntermediateDirectories: true)
    try! fm.createDirectory(at: sibling, withIntermediateDirectories: true)
    try! Data("ok".utf8).write(to: outside)

    let validDocx = docRun.appendingPathComponent("report.DOCX")
    let validPdf = pdfRun.appendingPathComponent("spec.pdf")
    let dotfile = docRun.appendingPathComponent(".docx")
    let htmlFile = docRun.appendingPathComponent("evil.html")
    let siblingDocx = sibling.appendingPathComponent("report.docx")
    let symlinkEscape = docRun.appendingPathComponent("escape.docx")
    for file in [validDocx, validPdf, dotfile, htmlFile, siblingDocx] {
      try! Data("ok".utf8).write(to: file)
    }
    try! fm.createSymbolicLink(at: symlinkEscape, withDestinationURL: outside)

    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(validDocx, kind: .office, cachesDirectory: caches)) != nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(validPdf, kind: .pdf, cachesDirectory: caches)) != nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(validPdf, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(validDocx, kind: .pdf, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(dotfile, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(htmlFile, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(siblingDocx, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(symlinkEscape, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(docRun, kind: .office, cachesDirectory: caches)) == nil)
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(URL(string: "https://example.com/a.docx")!, kind: .office, cachesDirectory: caches)) == nil)
    let traversal = docRun.appendingPathComponent("../../../../secret.docx")
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(traversal, kind: .office, cachesDirectory: caches)) == nil)

    // Redirecting the verb folder itself via symlink must be rejected.
    let redirectedCaches = root.appendingPathComponent("RedirectedCaches", isDirectory: true)
    let externalDir = root.appendingPathComponent("ExternalDocs", isDirectory: true)
    try! fm.createDirectory(at: redirectedCaches, withIntermediateDirectories: true)
    try! fm.createDirectory(at: externalDir, withIntermediateDirectories: true)
    let externalDocx = externalDir.appendingPathComponent("outside.docx")
    try! Data("ok".utf8).write(to: externalDocx)
    let symlinkedVerbFolder = redirectedCaches.appendingPathComponent("orca-document", isDirectory: true)
    try! fm.createSymbolicLink(at: symlinkedVerbFolder, withDestinationURL: externalDir)
    let viaSymlinkedFolder = symlinkedVerbFolder.appendingPathComponent("outside.docx")
    precondition((try? MobileWebShellDocumentPreviewPolicy.validatedFileURL(viaSymlinkedFolder, kind: .office, cachesDirectory: redirectedCaches)) == nil)
  }


  static func main() {
    checkGenerationMap()
    checkLoadStateMachine()
    checkKeyboardWarmup()
    checkDocumentPreviewPolicy()
    print("mobile web shell checks OK")
  }
}

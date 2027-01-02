import ExpoModulesCore
import QuickLook
import UIKit

// Only a focused descendant, such as Home's native search field, puts this view in the responder chain.
final class OrcaSearchShortcutView: ExpoView {
  let onDismissSearch = EventDispatcher()

  override var keyCommands: [UIKeyCommand]? {
    let close = #selector(dismissSearch(_:))
    let commands = [
      UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: close),
      UIKeyCommand(input: "k", modifierFlags: .command, action: close)
    ]
    for command in commands {
      command.wantsPriorityOverSystemBehavior = true
    }
    return commands
  }

  @objc private func dismissSearch(_ command: UIKeyCommand) {
    onDismissSearch()
  }
}

public class OrcaMobileWebShellModule: Module {
  private var pdfPreview: MobileWebShellPdfPreview?
  private weak var activePreviewController: QLPreviewController?
  private var memoryWarningObserver: NSObjectProtocol?
  private var launchPictureObservers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("OrcaMobileWebShell")

    OnCreate {
      memoryWarningObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.didReceiveMemoryWarningNotification,
        object: nil,
        queue: .main
      ) { _ in
        MobileWebShellSparePool.shared.didReceiveMemoryWarning()
      }
      launchPictureObservers = [
        NotificationCenter.default.addObserver(
          forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { _ in MobileWebShellLaunchPicture.appWillResignActive() },
        NotificationCenter.default.addObserver(
          forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in MobileWebShellLaunchPicture.appDidBecomeActive() }
      ]
    }

    OnDestroy {
      if let memoryWarningObserver {
        NotificationCenter.default.removeObserver(memoryWarningObserver)
      }
      launchPictureObservers.forEach(NotificationCenter.default.removeObserver)
      DispatchQueue.main.async {
        MobileWebShellSparePool.shared.discardAll()
      }
    }

    // Home boots the next one after its next foreground idle.
    OnAppEntersBackground {
      DispatchQueue.main.async {
        MobileWebShellSparePool.shared.discardAll()
      }
    }

    AsyncFunction("prepareSpareDocument") { (directory: String, sessionId: String, pathname: String?) -> Bool in
      MobileWebShellSparePool.shared.prepare(directory: directory, sessionId: sessionId, pathname: pathname)
    }.runOnQueue(.main)

    AsyncFunction("claimSpareDocument") { (directory: String, pathname: String?) -> String? in
      MobileWebShellSparePool.shared.claim(directory: directory, screen: pathname)
    }.runOnQueue(.main)

    AsyncFunction("discardSpareDocument") {
      MobileWebShellSparePool.shared.discardAll()
    }.runOnQueue(.main)

    AsyncFunction("liftLaunchCover") { () -> [String: Double]? in
      MobileWebShellLaunchCover.shared.lift()
    }.runOnQueue(.main)

    Function("launchCoverIsPicture") { () -> Bool in
      MobileWebShellLaunchCover.shared.isPicture
    }

    Function("keepLaunchPicture") {
      DispatchQueue.main.async {
        MobileWebShellLaunchPicture.keep()
      }
    }

    Function("rememberLaunchPage") { (note: String?) in
      try MobileWebShellLaunchPage.remember(note)
    }

    // The generation store's root as a file URL, created and excluded from backups.
    Function("generationStoreDirectory") { (name: String) throws -> String in
      try MobileWebShellGenerationStoreDirectory.prepare(name: name)
    }

    // Home calls this once it has a paired host, so a user with nothing to open pays nothing.
    Function("warmUp") {
      // A second's delay keeps the warm-up off the launch's first frames.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
        MobileWebShellWarmUp.start()
      }
    }

    AsyncFunction("presentPdf") { (url: URL) in
      try self.presentQuickLook(url, kind: .pdf)
    }.runOnQueue(.main)

    // Quick Look reads the type from the file's extension, so Office files need no MIME type here.
    AsyncFunction("presentDocument") { (url: URL, _: String) in
      try self.presentQuickLook(url, kind: .office)
    }.runOnQueue(.main)

    AsyncFunction("shareImage") { (url: URL, _: String) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        throw ImagePresenterUnavailableException()
      }
      presentImageShareSheet(url: url, from: presenter)
    }.runOnQueue(.main)

    AsyncFunction("saveImageToPhotos") { (url: URL, mime: String, promise: Promise) in
      saveImageToPhotoLibrary(url: url, mime: mime, promise: promise)
    }

    View(OrcaMobileWebShellView.self) {
      Events("onLoadState", "onBridgeMessage", "onExternalNavigation", "onBackEdgeSwipe", "onInteractiveKeyboardDragChange")

      Prop("generationDirectory") { (view: OrcaMobileWebShellView, value: String) in
        view.setGenerationDirectory(value)
      }

      Prop("sessionId") { (view: OrcaMobileWebShellView, value: String) in
        view.setSessionId(value)
      }

      Prop("bridgeEnabled") { (view: OrcaMobileWebShellView, value: Bool) in
        view.setBridgeEnabled(value)
      }

      Prop("appPage") { (view: OrcaMobileWebShellView, value: Bool) in
        view.setAppPage(value)
      }

      Prop("backEdgeSwipe") { (view: OrcaMobileWebShellView, value: Bool) in
        view.setBackEdgeSwipe(value)
      }

      Prop("backSwipeProgress") { (view: OrcaMobileWebShellView, value: Bool) in
        view.setBackSwipeProgress(value)
      }

      Prop("chatDismissZone") { (view: OrcaMobileWebShellView, value: [String: Double]?) in
        view.setChatDismissZone(value)
      }

      AsyncFunction("postBridgeMessage") {
        (view: OrcaMobileWebShellView, json: String, promise: Promise) in
        try view.postBridgeMessage(json, promise: promise)
      }

      AsyncFunction("restoreSearchFocus") { (view: OrcaMobileWebShellView) in
        view.restoreSearchFocus()
      }

      OnViewDidUpdateProps { (view: OrcaMobileWebShellView) in
        view.propsDidUpdate()
      }
    }

    View(OrcaSearchShortcutView.self) {
      Events("onDismissSearch")
    }
  }

  private func presentQuickLook(_ url: URL, kind: MobileWebShellDocumentPreviewKind) throws {
    guard let cachesDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
      throw DocumentPreviewInvalidFileException()
    }
    let validatedURL: URL
    do {
      validatedURL = try MobileWebShellDocumentPreviewPolicy.validatedFileURL(
        url,
        kind: kind,
        cachesDirectory: cachesDirectory
      )
    } catch {
      throw DocumentPreviewInvalidFileException()
    }
    guard QLPreviewController.canPreview(validatedURL as NSURL) else {
      throw Exception(
        name: "DocumentViewerUnavailableException",
        description: "Quick Look cannot preview this file",
        code: kind.noViewerCode
      )
    }
    guard let presenter = appContext?.utilities?.currentViewController() else {
      throw PdfPresenterUnavailableException()
    }
    // Preserve an active Quick Look data source; UIKit drops overlapping presentations silently.
    if activePreviewController == nil {
      pdfPreview = nil
    }
    guard activePreviewController == nil, presenter.presentedViewController == nil else {
      throw DocumentPreviewBusyException()
    }
    let controller = QLPreviewController()
    let preview = MobileWebShellPdfPreview(url: validatedURL) { [weak self, weak controller] in
      guard let self, self.activePreviewController === controller || self.activePreviewController == nil else {
        return
      }
      self.pdfPreview = nil
      self.activePreviewController = nil
    }
    controller.dataSource = preview
    controller.delegate = preview
    pdfPreview = preview
    activePreviewController = controller
    presenter.present(controller, animated: true)
  }
}

import ExpoModulesCore
import QuickLook

/// QLPreviewController holds its data source and delegate weakly, so the module keeps this alive until dismissal.
final class MobileWebShellPdfPreview: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let url: URL
  private let onDismiss: () -> Void

  init(url: URL, onDismiss: @escaping () -> Void) {
    self.url = url
    self.onDismiss = onDismiss
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
    1
  }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    url as NSURL
  }

  func previewControllerDidDismiss(_ controller: QLPreviewController) {
    onDismiss()
  }
}

final class PdfPresenterUnavailableException: Exception {
  override var reason: String {
    "No screen is available to present the file"
  }
}

final class DocumentPreviewInvalidFileException: Exception {
  override var reason: String {
    "The requested file cannot be previewed"
  }
}

final class DocumentPreviewBusyException: Exception {
  override var reason: String {
    "Another screen is already being presented"
  }
}

final class PdfThumbnailUnavailableException: Exception {
  override var reason: String {
    "The PDF's first page could not be drawn"
  }
}

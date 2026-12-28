import UIKit

final class MobileWebShellFileExport: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private let complete: (Bool) -> Void

  init(complete: @escaping (Bool) -> Void) {
    self.complete = complete
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    complete(!urls.isEmpty)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    complete(false)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    complete(false)
  }
}

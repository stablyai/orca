import Foundation

enum MobileWebShellDocumentPreviewKind {
  case pdf
  case office

  var cacheFolderName: String {
    switch self {
    case .pdf:
      return "orca-pdf"
    case .office:
      return "orca-document"
    }
  }

  var allowedExtensions: Set<String> {
    switch self {
    case .pdf:
      return ["pdf"]
    case .office:
      return ["doc", "docx", "ppt", "pptx", "xls", "xlsx"]
    }
  }

  var noViewerCode: String {
    switch self {
    case .pdf:
      return "native_pdf_no_viewer"
    case .office:
      return "native_document_no_viewer"
    }
  }
}

enum MobileWebShellDocumentPreviewValidationError: Error, Equatable {
  case invalidURL
  case outsideAllowedDirectory
  case missingOrNotRegularFile
  case unsupportedExtension
}

enum MobileWebShellDocumentPreviewPolicy {
  /// Restrict Quick Look to regular files with allowlisted extensions inside the verb's own cache folder.
  static func validatedFileURL(
    _ url: URL,
    kind: MobileWebShellDocumentPreviewKind,
    cachesDirectory: URL
  ) throws -> URL {
    guard url.isFileURL else {
      throw MobileWebShellDocumentPreviewValidationError.invalidURL
    }
    let canonicalCaches = cachesDirectory.resolvingSymlinksInPath().standardizedFileURL
    let allowedRoot = canonicalCaches
      .appendingPathComponent(kind.cacheFolderName, isDirectory: true)
      .standardizedFileURL
    // Reject if the verb folder itself is a symlink redirected outside cachesDirectory.
    guard allowedRoot.resolvingSymlinksInPath().standardizedFileURL.path == allowedRoot.path else {
      throw MobileWebShellDocumentPreviewValidationError.outsideAllowedDirectory
    }
    let resolved = url.resolvingSymlinksInPath().standardizedFileURL
    let rootPath = allowedRoot.path.hasSuffix("/") ? allowedRoot.path : allowedRoot.path + "/"
    guard resolved.path.hasPrefix(rootPath), resolved.path.count > rootPath.count else {
      throw MobileWebShellDocumentPreviewValidationError.outsideAllowedDirectory
    }
    let values = try? resolved.resourceValues(forKeys: [.isRegularFileKey])
    guard values?.isRegularFile == true else {
      throw MobileWebShellDocumentPreviewValidationError.missingOrNotRegularFile
    }
    let ext = resolved.pathExtension.lowercased()
    guard !ext.isEmpty, kind.allowedExtensions.contains(ext) else {
      throw MobileWebShellDocumentPreviewValidationError.unsupportedExtension
    }
    return resolved
  }
}

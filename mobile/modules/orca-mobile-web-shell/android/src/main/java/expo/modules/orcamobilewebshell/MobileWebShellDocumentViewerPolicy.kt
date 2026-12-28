package expo.modules.orcamobilewebshell

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.util.Locale

internal const val PDF_DOCUMENT_MIME = "application/pdf"

internal val PDF_MIME_BY_EXTENSION = mapOf(
  "pdf" to PDF_DOCUMENT_MIME
)

internal val OFFICE_MIME_BY_EXTENSION = mapOf(
  "doc" to "application/msword",
  "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "ppt" to "application/vnd.ms-powerpoint",
  "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "xls" to "application/vnd.ms-excel",
  "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
)

private val PROBE_SPEC_BY_MIME: Map<String, Pair<String, String>> = buildMap {
  put(PDF_DOCUMENT_MIME, "orca-pdf" to "pdf")
  OFFICE_MIME_BY_EXTENSION.forEach { (extension, mime) ->
    put(mime, "orca-document" to extension)
  }
}

private fun mimeForFileName(
  fileName: String,
  allowedMimeByExtension: Map<String, String>
): String? {
  val dot = fileName.lastIndexOf('.')
  if (dot <= 0 || dot == fileName.length - 1) {
    return null
  }
  val extension = fileName.substring(dot + 1).lowercase(Locale.US)
  return allowedMimeByExtension[extension]
}

/** Confines ACTION_VIEW launches to real regular files inside Orca's FileProvider cache folder with matching allowlisted MIME types. */
internal fun validateDocumentViewerTarget(
  uriString: String,
  mime: String,
  packageName: String,
  cacheDir: File,
  folder: String,
  allowedMimeByExtension: Map<String, String>
): Pair<Uri, String> {
  val parsedUri = Uri.parse(uriString)
  val expectedAuthority = "$packageName.FileSystemFileProvider"
  if (
    parsedUri.scheme != "content" ||
    parsedUri.authority != expectedAuthority ||
    parsedUri.query != null ||
    parsedUri.fragment != null
  ) {
    throw CodedException("native_verb_params", "Document URI is outside Orca's FileProvider", null)
  }
  val segments = parsedUri.pathSegments
  if (
    segments.size < 3 ||
    segments[0] != "cached_expo_files" ||
    segments[1] != folder ||
    segments.any { segment ->
      segment.isEmpty() ||
        segment == "." ||
        segment == ".." ||
        segment.contains('/') ||
        segment.contains('\\') ||
        segment.contains('\u0000')
    }
  ) {
    throw CodedException("native_verb_params", "Document path is outside Orca's cache folder", null)
  }
  val canonicalCache = cacheDir.canonicalFile
  val expectedFolder = File(canonicalCache, folder)
  if (!expectedFolder.isDirectory || expectedFolder.canonicalFile != expectedFolder) {
    throw CodedException("native_verb_params", "Document cache folder is invalid", null)
  }
  val target = segments.drop(2).fold(expectedFolder) { current, segment -> File(current, segment) }
  val canonicalTarget = target.canonicalFile
  val rootPrefix = expectedFolder.path + File.separator
  if (!canonicalTarget.isFile || !canonicalTarget.path.startsWith(rootPrefix)) {
    throw CodedException("native_verb_params", "Document file escapes Orca's cache folder", null)
  }
  val uriMime = mimeForFileName(segments.last(), allowedMimeByExtension)
  val canonicalMime = mimeForFileName(canonicalTarget.name, allowedMimeByExtension)
  val normalizedMime = mime.lowercase(Locale.US)
  if (uriMime == null || canonicalMime != uriMime || uriMime != normalizedMime) {
    throw CodedException("native_verb_params", "Document MIME does not match an allowed type", null)
  }
  return parsedUri to uriMime
}

internal fun buildDocumentProbeTarget(packageName: String, mime: String): Pair<Uri, String> {
  val normalizedMime = mime.lowercase(Locale.US)
  val (folder, extension) = PROBE_SPEC_BY_MIME[normalizedMime]
    ?: throw CodedException("native_verb_params", "Unsupported document MIME type", null)
  val probeUri = Uri.Builder()
    .scheme("content")
    .authority("$packageName.FileSystemFileProvider")
    .appendPath("cached_expo_files")
    .appendPath(folder)
    .appendPath("probe.$extension")
    .build()
  return probeUri to normalizedMime
}

internal fun buildDocumentViewerIntent(uri: Uri, mime: String): Intent {
  return Intent(Intent.ACTION_VIEW).apply {
    setDataAndType(uri, mime)
    clipData = ClipData.newRawUri(null, uri)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
}

package expo.modules.orcamobilewebshell

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.util.concurrent.ConcurrentHashMap

internal class MobileWebShellFileSave {
  private val pending = ConcurrentHashMap.newKeySet<Uri>()

  fun stage(context: Context, uri: Uri, mime: String): String {
    check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
    val source = stagedSource(context, uri)
    val resolver = context.contentResolver
    val target = checkNotNull(resolver.insert(
      MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
      ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, source.name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Orca")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
    ))
    try {
      copy(context, source, target)
      pending.add(target)
      return target.toString()
    } catch (error: Exception) {
      resolver.delete(target, null, null)
      throw error
    }
  }

  fun copyToDocument(context: Context, uri: Uri, target: Uri) {
    require(target.scheme == "content")
    copy(context, stagedSource(context, uri), target)
  }

  private fun stagedSource(context: Context, uri: Uri): File {
    val root = File(context.cacheDir, "orca-file-save").canonicalFile
    val source = File(requireNotNull(uri.path)).canonicalFile
    require(uri.scheme == "file" && source.parentFile?.parentFile == root && source.isFile)
    return source
  }

  private fun copy(context: Context, source: File, target: Uri) {
    val bytes = source.inputStream().use { input ->
      checkNotNull(context.contentResolver.openOutputStream(target, "wt")).use { output ->
        input.copyTo(output, 64 * 1024)
      }
    }
    check(bytes == source.length())
  }

  fun finish(context: Context, target: Uri, publish: Boolean) {
    require(pending.remove(target))
    val resolver = context.contentResolver
    var published = false
    try {
      if (publish) {
        val count = resolver.update(target, ContentValues().apply {
          put(MediaStore.MediaColumns.IS_PENDING, 0)
        }, null, null)
        check(count == 1)
        published = true
      }
    } finally {
      if (!published) resolver.delete(target, null, null)
    }
  }
}

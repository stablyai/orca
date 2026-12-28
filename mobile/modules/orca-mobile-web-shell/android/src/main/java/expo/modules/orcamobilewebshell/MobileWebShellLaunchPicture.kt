package expo.modules.orcamobilewebshell

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Home as it was last left, kept in the app's own files as Android keeps its picture for Recents. */
internal object MobileWebShellLaunchPicture {
  private const val FILE = "orca-launch-picture.jpg"
  private const val QUALITY = 92
  private val main = Handler(Looper.getMainLooper())
  private val writer = Executors.newSingleThreadExecutor()

  private val generation = AtomicInteger()

  fun forget(context: Context) {
    replace(File(context.filesDir, FILE))
  }

  /** Copies what the window shows now; a sheet or shade the system draws over it is not in it. */
  fun keep(activity: Activity) {
    val window = activity.window ?: return
    val decor = window.decorView
    if (decor.width <= 0 || decor.height <= 0 || !decor.isAttachedToWindow) return
    val file = File(activity.filesDir, FILE)
    val asked = replace(file)
    val picture = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
    // It throws once the window has lost its surface, which is only a launch with the logo.
    runCatching {
      PixelCopy.request(window, picture, { result ->
        if (result == PixelCopy.SUCCESS) writer.execute { write(file, picture, asked) }
      }, main)
    }
  }

  /** The picture for a launch in this window, used up; null when the window is another size now. */
  fun take(activity: Activity): Bitmap? {
    val file = File(activity.filesDir, FILE)
    val size = activity.windowManager.run {
      if (android.os.Build.VERSION.SDK_INT >= 30) currentWindowMetrics.bounds else null
    } ?: return null
    val picture = runCatching { BitmapFactory.decodeFile(file.path) }.getOrNull()
    file.delete()
    return picture?.takeIf { it.width == size.width() && it.height == size.height() }
  }

  /** Drops the picture there is, and any still being written. */
  @Synchronized
  private fun replace(file: File): Int {
    file.delete()
    return generation.incrementAndGet()
  }

  @Synchronized
  private fun publish(next: File, file: File, asked: Int): Boolean =
    generation.get() == asked && next.renameTo(file)

  private fun write(file: File, picture: Bitmap, asked: Int) {
    if (generation.get() != asked) return
    val next = File(file.path + ".next")
    val whole = runCatching {
      next.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }
    }.getOrDefault(false)
    if (!whole || !publish(next, file, asked)) next.delete()
  }
}

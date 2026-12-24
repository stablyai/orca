package expo.modules.orcahomeshortcuts

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.util.Base64
import java.io.IOException
import java.net.URL

// An adaptive icon is 108dp, of which launchers show at most the middle 72dp.
private const val ICON_DP = 108
private const val VISIBLE_DP = 72
// MobileBotAvatar's letter size.
private const val TEXT_SCALE = 0.6f
private const val METRO_TIMEOUT_MS = 10_000

internal class HomeShortcutIconPainter(private val context: Context) {
  fun paint(icon: HomeShortcutIconRecord): Bitmap {
    val density = context.resources.displayMetrics.density
    val size = (ICON_DP * density).toInt()
    val face = VISIBLE_DP * density
    val inset = (size - face) / 2
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.parseColor(icon.background))
    icon.text?.let { drawText(canvas, it, size / 2f, face) }
    canvas.clipRect(inset, inset, inset + face, inset + face)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    for (layer in icon.layers) {
      val left = inset + layer.left * face
      val top = inset + layer.top * face
      val target = RectF(left, top, left + layer.width * face, top + layer.height * face)
      val picture = decode(layer.uri, target.width().toInt())
      canvas.drawBitmap(picture, null, target, paint)
      picture.recycle()
    }
    return bitmap
  }

  private fun drawText(canvas: Canvas, text: HomeShortcutTextRecord, center: Float, face: Float) {
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor(text.color)
      textAlign = Paint.Align.CENTER
      textSize = face * TEXT_SCALE
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }
    canvas.drawText(text.value, center, center - (paint.ascent() + paint.descent()) / 2, paint)
  }

  private fun decode(uri: String, targetWidth: Int): Bitmap {
    val bytes = read(uri)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    var sample = 1
    while (options.outWidth / (sample * 2) >= targetWidth) {
      sample *= 2
    }
    options.inJustDecodeBounds = false
    options.inSampleSize = sample
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
      ?: throw IOException("the shortcut picture is not an image")
  }

  // React Native names a bundled picture by its resource in a release and by Metro's URL in development.
  private fun read(uri: String): ByteArray {
    if (uri.startsWith("data:")) {
      return Base64.decode(uri.substringAfter(','), Base64.DEFAULT)
    }
    if (uri.startsWith("http://") || uri.startsWith("https://")) {
      val connection = URL(uri).openConnection().apply {
        connectTimeout = METRO_TIMEOUT_MS
        readTimeout = METRO_TIMEOUT_MS
      }
      return connection.getInputStream().use { it.readBytes() }
    }
    val resources = context.resources
    val id = resources.getIdentifier(uri, "drawable", context.packageName)
    if (id == 0) {
      throw IOException("no bundled picture named $uri")
    }
    return resources.openRawResource(id).use { it.readBytes() }
  }
}

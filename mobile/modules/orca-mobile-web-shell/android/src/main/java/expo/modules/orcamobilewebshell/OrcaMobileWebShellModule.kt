package expo.modules.orcamobilewebshell

import android.content.ActivityNotFoundException
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Base64
import androidx.webkit.WebViewCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File

class OrcaMobileWebShellModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  // Kept so teardown unregisters from the same context after React has let go of it.
  private var callbacksContext: Context? = null

  // A spare is the first thing to give back: nothing is shown by it. UI_HIDDEN, above RUNNING_LOW, is
  // the app leaving the foreground; an activity pause is not, since a notification tap or deep link
  // pauses it on the way to the screen that would claim the spare.
  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) discardSpare()
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = discardSpare()
  }

  private fun presentInViewer(
    uri: String,
    mime: String,
    folder: String,
    allowedMimeByExtension: Map<String, String>,
    noViewerCode: String
  ) {
    val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
    val (parsedUri, canonicalMime) = validateDocumentViewerTarget(
      uriString = uri,
      mime = mime,
      packageName = activity.packageName,
      cacheDir = activity.cacheDir,
      folder = folder,
      allowedMimeByExtension = allowedMimeByExtension
    )
    val intent = buildDocumentViewerIntent(parsedUri, canonicalMime)
    try {
      activity.startActivity(intent)
    } catch (error: ActivityNotFoundException) {
      // The bridge forwards this code to the page as a refusal it can name.
      throw CodedException(noViewerCode, "No installed app opens $canonicalMime", error)
    }
  }

  // Callbacks and OnDestroy can run off the main thread, and the pool's WebViews must not.
  private fun discardSpare() {
    main.post { MobileWebShellSparePool.discardAll() }
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaMobileWebShell")

    OnCreate {
      callbacksContext = appContext.reactContext?.applicationContext?.also {
        it.registerComponentCallbacks(memoryCallbacks)
      }
    }

    OnDestroy {
      callbacksContext?.unregisterComponentCallbacks(memoryCallbacks)
      callbacksContext = null
      discardSpare()
    }

    OnActivityDestroys {
      discardSpare()
    }

    // Page builds live in filesDir: "Clear cache", cleaner apps and low storage empty cacheDir, which cost a full
    // download on the next open. allowBackup false and the device-transfer rules keep them on this phone.
    Function("generationStoreDirectory") { name: String ->
      val filesDir = appContext.reactContext?.filesDir ?: throw Exceptions.ReactContextLost()
      val directory = File(filesDir, name)
      // A full disk can refuse the folder; the caller then keeps the old root.
      if (!directory.mkdirs() && !directory.isDirectory) throw UnableToCreateGenerationStoreException()
      Uri.fromFile(directory).toString()
    }

    // Lets isolation-unavailable name the WebView to update.
    Function("currentWebViewProvider") {
      val context = appContext.reactContext ?: return@Function null
      val info = WebViewCompat.getCurrentWebViewPackage(context) ?: return@Function null
      val version = info.versionName ?: return@Function null
      val name = info.applicationInfo?.loadLabel(context.packageManager)?.toString() ?: info.packageName
      val hasShellFeatures = mobileWebShellNetworkFence(context) != MobileWebShellNetworkFence.UNAVAILABLE
      mapOf("name" to name, "version" to version, "hasShellFeatures" to hasShellFeatures)
    }

    AsyncFunction("prepareSpareDocument") { directory: String, sessionId: String ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      MobileWebShellSparePool.prepare(activity, directory, sessionId)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("claimSpareDocument") { directory: String ->
      MobileWebShellSparePool.claim(directory)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("discardSpareDocument") {
      MobileWebShellSparePool.discardAll()
    }.runOnQueue(Queues.MAIN)

    // Takes a FileProvider content:// URI; the grant lets the chosen viewer read Orca's cache file.
    AsyncFunction("presentPdf") { uri: String ->
      presentInViewer(
        uri = uri,
        mime = PDF_DOCUMENT_MIME,
        folder = "orca-pdf",
        allowedMimeByExtension = PDF_MIME_BY_EXTENSION,
        noViewerCode = "native_pdf_no_viewer"
      )
    }

    AsyncFunction("presentDocument") { uri: String, mime: String ->
      presentInViewer(
        uri = uri,
        mime = mime,
        folder = "orca-document",
        allowedMimeByExtension = OFFICE_MIME_BY_EXTENSION,
        noViewerCode = "native_document_no_viewer"
      )
    }

    // Check before transferring up to 256 MB over mobile/relay when no installed app handles the type.
    AsyncFunction("canPresentDocument") { mime: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val (probeUri, canonicalMime) = buildDocumentProbeTarget(activity.packageName, mime)
      val intent = buildDocumentViewerIntent(probeUri, canonicalMime)
      activity.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY).isNotEmpty()
    }

    AsyncFunction("shareImage") { uri: String, mime: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      presentImageShareSheet(activity, Uri.parse(uri), mime)
    }

    // Off the queue every module shares: a video can be 256 MB.
    AsyncFunction("saveImageToPhotos") { uri: String, mime: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      saveImageToGallery(context, Uri.parse(uri), mime)
    }.runOnQueue(appContext.backgroundCoroutineScope)

    // Draws a local PDF's first page onto white as a JPEG, for document tiles in chat.
    AsyncFunction("renderPdfThumbnail") { uri: String, width: Int ->
      val path = Uri.parse(uri).path ?: throw CodedException("native_pdf_unreadable", "Not a file URI", null)
      ParcelFileDescriptor.open(File(path), ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
        PdfRenderer(descriptor).use { renderer ->
          if (renderer.pageCount == 0) {
            throw CodedException("native_pdf_unreadable", "The PDF has no pages", null)
          }
          renderer.openPage(0).use { page ->
            // The page's top in the tile's 4:3 shape, at true scale: where a document shows its title.
            val bitmap = Bitmap.createBitmap(width, width * 3 / 4, Bitmap.Config.ARGB_8888)
            val scale = width.toFloat() / page.width.coerceAtLeast(1)
            try {
              bitmap.eraseColor(Color.WHITE)
              page.render(
                bitmap,
                null,
                Matrix().apply { setScale(scale, scale) },
                PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY
              )
              val jpeg = ByteArrayOutputStream()
              bitmap.compress(Bitmap.CompressFormat.JPEG, 80, jpeg)
              Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
            } finally {
              bitmap.recycle()
            }
          }
        }
      }
    }

    View(OrcaMobileWebShellView::class) {
      Events("onLoadState", "onBridgeMessage", "onExternalNavigation")

      Prop("generationDirectory") { view: OrcaMobileWebShellView, value: String ->
        view.setGenerationDirectory(value)
      }

      Prop("sessionId") { view: OrcaMobileWebShellView, value: String ->
        view.setSessionId(value)
      }

      Prop("bridgeEnabled") { view: OrcaMobileWebShellView, value: Boolean ->
        view.setBridgeEnabled(value)
      }

      AsyncFunction("postBridgeMessage") { view: OrcaMobileWebShellView, json: String ->
        view.postBridgeMessage(json)
      }

      OnViewDidUpdateProps { view: OrcaMobileWebShellView ->
        view.propsDidUpdate()
      }

      OnViewDestroys { view: OrcaMobileWebShellView ->
        view.destroyWebView()
      }
    }
  }
}

private class UnableToCreateGenerationStoreException :
  CodedException("The page build folder could not be created")

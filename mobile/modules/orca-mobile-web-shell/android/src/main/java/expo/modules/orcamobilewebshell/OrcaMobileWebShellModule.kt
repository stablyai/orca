package expo.modules.orcamobilewebshell

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.webkit.WebViewCompat
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class OrcaMobileWebShellModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  // Kept so teardown unregisters from the same context after React has let go of it.
  private var callbacksContext: Context? = null
  // This module belongs to one window's React runtime; its spare document lives in that window only.
  private var windowActivity: Activity? = null
  private fun spareActivity(): Activity? = windowActivity ?: appContext.currentActivity

  // A spare is the first thing to give back: nothing is shown by it. UI_HIDDEN, above RUNNING_LOW, is
  // the app leaving the foreground; an activity pause is not, since a notification tap or deep link
  // pauses it on the way to the screen that would claim the spare.
  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) discardAllSpares()
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = discardAllSpares()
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
  private fun discardAllSpares() {
    main.post { MobileWebShellSparePool.discardAll() }
  }

  private fun discardSpare() {
    val activity = spareActivity()
    main.post {
      if (activity != null) {
        MobileWebShellSparePool.discardFor(activity)
      } else {
        MobileWebShellSparePool.discardAll()
      }
    }
  }

  private fun discardSpareDocument() {
    val activity = spareActivity()
    main.post {
      if (activity != null) {
        MobileWebShellSparePool.discardFor(activity)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaMobileWebShell")

    OnCreate {
      callbacksContext = appContext.reactContext?.applicationContext?.also {
        it.registerComponentCallbacks(memoryCallbacks)
      }
      (appContext.reactContext as? ReactContext)?.addExtraWindowEventListener(MobileWebShellKeyboardMotion.sheets)
    }

    OnActivityEntersForeground {
      windowActivity = appContext.currentActivity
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

    Function("keyboardMotion") { MobileWebShellKeyboardMotion.current() }

    // Lets isolation-unavailable name the WebView to update.
    Function("currentWebViewProvider") {
      val context = appContext.reactContext ?: return@Function null
      val info = WebViewCompat.getCurrentWebViewPackage(context) ?: return@Function null
      val version = info.versionName ?: return@Function null
      val name = info.applicationInfo?.loadLabel(context.packageManager)?.toString() ?: info.packageName
      val hasShellFeatures = mobileWebShellNetworkFence(context) != MobileWebShellNetworkFence.UNAVAILABLE
      mapOf("name" to name, "version" to version, "hasShellFeatures" to hasShellFeatures)
    }

    AsyncFunction("prepareSpareDocument") { directory: String, sessionId: String, pathname: String? ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      windowActivity = activity
      MobileWebShellSparePool.prepare(activity, directory, sessionId, pathname)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("claimSpareDocument") { directory: String, pathname: String? ->
      val activity = appContext.currentActivity ?: windowActivity ?: return@AsyncFunction null
      windowActivity = activity
      MobileWebShellSparePool.claim(activity, directory, pathname)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("discardSpareDocument") {
      discardSpareDocument()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("liftLaunchCover") {
      MobileWebShellLaunchCover.lift()
    }.runOnQueue(Queues.MAIN)

    Function("launchCoverIsPicture") { MobileWebShellLaunchCover.isPicture }

    Function("keepLaunchPicture") {
      appContext.currentActivity?.let { activity ->
        main.post { MobileWebShellLaunchPicture.keep(activity) }
      }
      Unit
    }

    Function("rememberLaunchPage") { note: String? ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      MobileWebShellLaunchPage.remember(context, note)
    }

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

      Prop("appPage") { view: OrcaMobileWebShellView, value: Boolean ->
        view.setAppPage(value)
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

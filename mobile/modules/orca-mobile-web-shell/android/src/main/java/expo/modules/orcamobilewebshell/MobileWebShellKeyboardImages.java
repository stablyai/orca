package expo.modules.orcamobilewebshell;

import android.content.Context;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import android.text.InputType;
import android.util.Base64;
import android.util.Log;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.WebView;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.core.view.inputmethod.InputContentInfoCompat;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;

/**
 * Lets the keyboard insert images (clipboard strip, stickers) into the chat composer. Chromium
 * declares no image types for web fields, so keyboards refuse; the shell declares them and hands
 * each image to the page as the paste event its composer already attaches from.
 */
final class MobileWebShellKeyboardImages {
  private static final String[] TYPES = {"image/*"};
  // Mirrors CLIPBOARD_IMAGE_MAX_SOURCE_BYTES in src/shared/clipboard/clipboard-image.ts.
  private static final int MAX_BYTES = 18 * 1024 * 1024;
  // One thread, so images reach the page in the order the keyboard committed them.
  private static final ExecutorService READER = Executors.newSingleThreadExecutor();
  private static final AtomicInteger IDS = new AtomicInteger();
  // Records the field that accepted an image; a replaced document has no record of it.
  private static final String REMEMBER =
      "(window.orcaImageTargets||(window.orcaImageTargets={}))[%d]=document.activeElement";
  // No selector for the composer: older hosts serve composers with no marker to select them by.
  private static final String PASTE =
      "(function(id,base64,type){"
          + "var targets=window.orcaImageTargets||{},field=targets[id];"
          + "delete targets[id];"
          + "if(!field||field!==document.activeElement)return;"
          + "var binary=atob(base64),bytes=new Uint8Array(binary.length);"
          + "for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);"
          + "var data=new DataTransfer();"
          + "data.items.add(new File([bytes],'image',{type:type}));"
          + "field.dispatchEvent(new ClipboardEvent('paste',"
          + "{clipboardData:data,bubbles:true,cancelable:true}));"
          + "})";

  // The View-based wrapper ties the read grant to an object's lifetime, not to the read below.
  @SuppressWarnings("deprecation")
  static InputConnection accept(WebView view, InputConnection connection, EditorInfo info) {
    // Only multiline fields: the composer is one, and the terminal's inputs are not.
    if (connection == null || (info.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0) {
      return connection;
    }
    EditorInfoCompat.setContentMimeTypes(info, TYPES);
    return InputConnectionCompat.createWrapper(
        connection, info, (content, flags, options) -> commit(view, content, flags));
  }

  /** Answers the keyboard at once: this thread also carries typing, so the image is read elsewhere. */
  private static boolean commit(WebView view, InputContentInfoCompat content, int flags) {
    Uri uri = content.getContentUri();
    // A file: URI or one of this app's providers would let a keyboard name our private files.
    if (!"content".equals(uri.getScheme()) || isOwnProvider(view.getContext(), uri)) return false;
    boolean granted = (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
    if (granted) {
      try {
        content.requestPermission();
      } catch (Exception error) {
        return false;
      }
    }
    int id = IDS.incrementAndGet();
    view.post(() -> view.evaluateJavascript(String.format(Locale.ROOT, REMEMBER, id), null));
    READER.execute(
        () -> {
          // The provider is another app, and a large image can exhaust memory: drop, don't crash.
          try {
            deliver(view, uri, id);
          } catch (IOException | RuntimeException | OutOfMemoryError error) {
            Log.w("OrcaKeyboardImage", "Keyboard image dropped", error);
          } finally {
            if (granted) content.releasePermission();
          }
        });
    return true;
  }

  private static boolean isOwnProvider(Context context, Uri uri) {
    // getHost, not getAuthority: "0@authority" reaches the same provider.
    ProviderInfo provider =
        context.getPackageManager().resolveContentProvider(String.valueOf(uri.getHost()), 0);
    return provider != null && context.getPackageName().equals(provider.packageName);
  }

  private static void deliver(WebView view, Uri uri, int id) throws IOException {
    String type = view.getContext().getContentResolver().getType(uri);
    if (type == null || !type.startsWith("image/")) return;
    String base64 = read(view, uri);
    if (base64 == null) return;
    String script = PASTE + "(" + id + ",\"" + base64 + "\"," + JSONObject.quote(type) + ")";
    view.post(() -> view.evaluateJavascript(script, null));
  }

  private static String read(WebView view, Uri uri) throws IOException {
    try (InputStream input = view.getContext().getContentResolver().openInputStream(uri)) {
      if (input == null) return null;
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      byte[] chunk = new byte[64 * 1024];
      for (int count = input.read(chunk); count != -1; count = input.read(chunk)) {
        if (bytes.size() + count > MAX_BYTES) return null;
        bytes.write(chunk, 0, count);
      }
      return bytes.size() == 0 ? null : Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    }
  }
}

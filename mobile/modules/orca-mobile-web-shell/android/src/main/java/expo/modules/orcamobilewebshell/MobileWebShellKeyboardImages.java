package expo.modules.orcamobilewebshell;

import android.content.ClipData;
import android.net.Uri;
import android.text.InputType;
import android.util.Base64;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.WebView;
import androidx.core.view.ContentInfoCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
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
  // Sent to whatever is focused: older hosts serve composers with no marker to select them by.
  private static final String PASTE =
      "(function(base64,type){"
          + "var field=document.activeElement;"
          + "if(!field)return;"
          + "var binary=atob(base64),bytes=new Uint8Array(binary.length);"
          + "for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);"
          + "var data=new DataTransfer();"
          + "data.items.add(new File([bytes],'image',{type:type}));"
          + "field.dispatchEvent(new ClipboardEvent('paste',"
          + "{clipboardData:data,bubbles:true,cancelable:true}));"
          + "})";

  static void listen(WebView view) {
    ViewCompat.setOnReceiveContentListener(
        view, TYPES, (target, content) -> paste(view, content) ? null : content);
  }

  static InputConnection accept(WebView view, InputConnection connection, EditorInfo info) {
    // Only multiline fields: the composer is one, and the terminal's inputs are not.
    if (connection == null || (info.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0) {
      return connection;
    }
    EditorInfoCompat.setContentMimeTypes(info, TYPES);
    return InputConnectionCompat.createWrapper(view, connection, info);
  }

  /** Reads on the keyboard's call, while its read grant on the URI is certainly held. */
  private static boolean paste(WebView view, ContentInfoCompat content) {
    // The keyboard's provider is another app, and a large image can exhaust memory: refuse, don't crash.
    try {
      return deliver(view, content);
    } catch (IOException | RuntimeException | OutOfMemoryError error) {
      return false;
    }
  }

  private static boolean deliver(WebView view, ContentInfoCompat content) throws IOException {
    if (content.getSource() != ContentInfoCompat.SOURCE_INPUT_METHOD) return false;
    ClipData clip = content.getClip();
    Uri uri = clip.getItemAt(0).getUri();
    // A file: URI would let a keyboard name this app's own private files.
    if (uri == null || !"content".equals(uri.getScheme())) return false;
    String type = view.getContext().getContentResolver().getType(uri);
    if (type == null || !type.startsWith("image/")) return false;
    String base64 = read(view, uri);
    if (base64 == null) return false;
    String script = PASTE + "(\"" + base64 + "\"," + JSONObject.quote(type) + ")";
    view.post(() -> view.evaluateJavascript(script, null));
    return true;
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

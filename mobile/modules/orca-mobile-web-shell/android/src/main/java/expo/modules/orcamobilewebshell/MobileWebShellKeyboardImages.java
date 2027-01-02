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
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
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
  private static final long READ_TIMEOUT_NANOS = TimeUnit.SECONDS.toNanos(10);
  // A stamp marks whatever is focused when it runs. If focus has already moved, nothing may be
  // delivered until the new field's connection has opened and marked it again.
  private static final long STAMP_SETTLE_NANOS = TimeUnit.MILLISECONDS.toNanos(500);
  // A thread per image, so a provider that never answers holds up only itself. Capped because such
  // a read can ignore its cancel and keep its thread, so it counts until the provider returns.
  private static final ExecutorService READERS =
      new ThreadPoolExecutor(0, 4, 60, TimeUnit.SECONDS, new SynchronousQueue<>());
  // One thread, so images reach the page in the order the keyboard committed them.
  private static final ExecutorService DELIVERY = Executors.newSingleThreadExecutor();
  // Read images wait in memory behind a slow one, so commits are counted until delivery too.
  private static final Semaphore PENDING = new Semaphore(6);
  private static final AtomicInteger CONNECTIONS = new AtomicInteger();
  // Marks the field a keyboard connection opened on, before that connection can commit anything.
  private static final String STAMP =
      "if(document.activeElement)document.activeElement.orcaImageConnection=%d";
  // No selector for the composer: older hosts serve composers with no marker to select them by.
  private static final String PASTE =
      "(function(connection,base64,type){"
          + "var field=document.activeElement;"
          + "if(!field||field.orcaImageConnection!==connection)return;"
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
    if (connection == null) {
      return null;
    }
    int id = CONNECTIONS.incrementAndGet();
    long settled = System.nanoTime() + STAMP_SETTLE_NANOS;
    // Every connection marks its field, so a late mark from an older one is overwritten.
    view.post(() -> view.evaluateJavascript(String.format(Locale.ROOT, STAMP, id), null));
    // Only multiline fields take images: the composer is one, and the terminal's inputs are not.
    if ((info.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0) {
      return connection;
    }
    EditorInfoCompat.setContentMimeTypes(info, TYPES);
    return InputConnectionCompat.createWrapper(
        connection, info, (content, flags, options) -> commit(view, content, flags, id, settled));
  }

  /** Answers the keyboard at once: this thread also carries typing, so the image is read elsewhere. */
  private static boolean commit(
      WebView view, InputContentInfoCompat content, int flags, int connection, long settled) {
    Uri uri = content.getContentUri();
    // A file: URI or one of this app's providers would let a keyboard name our private files.
    if (!"content".equals(uri.getScheme()) || isOwnProvider(view.getContext(), uri)) return false;
    if (!PENDING.tryAcquire()) return false;
    boolean granted = (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
    if (granted) {
      try {
        content.requestPermission();
      } catch (Exception error) {
        PENDING.release();
        return false;
      }
    }
    long deadline = System.nanoTime() + READ_TIMEOUT_NANOS;
    Future<String> script;
    try {
      script =
          READERS.submit(
              () -> {
                String paste = pasteScript(view, uri, connection);
                // get() returns a finished result however late it asks, so judge lateness here.
                if (System.nanoTime() - deadline >= 0) throw new TimeoutException("Read too slow");
                return paste;
              });
    } catch (RejectedExecutionException error) {
      Log.w("OrcaKeyboardImage", "Keyboard image refused: every reader is busy", error);
      if (granted) content.releasePermission();
      PENDING.release();
      return false;
    }
    DELIVERY.execute(
        () -> {
          try {
            String paste = script.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS);
            // Returns at once for any connection older than the settle time.
            TimeUnit.NANOSECONDS.sleep(settled - System.nanoTime());
            if (paste != null) view.post(() -> view.evaluateJavascript(paste, null));
          } catch (ExecutionException | TimeoutException | InterruptedException error) {
            // The reader only returns a value, so an abandoned one can never deliver late.
            Log.w("OrcaKeyboardImage", "Keyboard image dropped", error);
          } finally {
            script.cancel(true);
            if (granted) content.releasePermission();
            PENDING.release();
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

  private static String pasteScript(WebView view, Uri uri, int connection) throws IOException {
    String type = view.getContext().getContentResolver().getType(uri);
    if (type == null || !type.startsWith("image/")) return null;
    String base64 = read(view, uri);
    if (base64 == null) return null;
    return PASTE + "(" + connection + ",\"" + base64 + "\"," + JSONObject.quote(type) + ")";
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

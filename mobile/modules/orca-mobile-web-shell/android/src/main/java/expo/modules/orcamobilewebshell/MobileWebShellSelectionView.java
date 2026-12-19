package expo.modules.orcamobilewebshell;

import android.content.Context;
import android.graphics.Rect;
import android.os.Build;
import android.text.InputType;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.webkit.WebView;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;

final class MobileWebShellSelectionView extends WebView {
  private static final int LIVE_INPUT_TYPE_MASK =
      InputType.TYPE_MASK_CLASS | InputType.TYPE_MASK_VARIATION |
      InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_CAP_WORDS |
      InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_AUTO_CORRECT |
      InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS | InputType.TYPE_TEXT_FLAG_MULTI_LINE;
  private static final int LIVE_INPUT_TYPE =
      InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT |
      InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;

  private int activeSelections;
  private int previousLayerType;
  private boolean editing;
  private boolean protectedLayer;

  MobileWebShellSelectionView(Context context) {
    super(context);
  }

  @Override
  public InputConnection onCreateInputConnection(EditorInfo info) {
    InputConnection connection = super.onCreateInputConnection(info);
    editing = hasFocus() && connection != null && info.inputType != InputType.TYPE_NULL;
    if (editing && isLiveInputLearningSuppressionRequested(
        Build.VERSION.SDK_INT, info.inputType, info.imeOptions)) {
      info.inputType &= ~InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS;
      info.imeOptions = (info.imeOptions & ~EditorInfo.IME_MASK_ACTION)
          | EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
    }
    updateLayer();
    return connection;
  }

  // The reserved DOM attributes identify the editor in its own connection, including the first one.
  static boolean isLiveInputLearningSuppressionRequested(int sdkVersion, int inputType, int imeOptions) {
    return sdkVersion >= Build.VERSION_CODES.O
        && (inputType & LIVE_INPUT_TYPE_MASK) == LIVE_INPUT_TYPE
        && (imeOptions & EditorInfo.IME_MASK_ACTION) == EditorInfo.IME_ACTION_SEND;
  }

  @Override
  protected void onFocusChanged(boolean focused, int direction, Rect previous) {
    super.onFocusChanged(focused, direction, previous);
    if (!focused) {
      editing = false;
      updateLayer();
    }
  }

  private void updateLayer() {
    boolean protect = editing || activeSelections > 0;
    if (protect == protectedLayer) return;
    if (protect) {
      previousLayerType = getLayerType();
      // Both insertion and selection magnifiers need a dedicated GPU readback texture.
      setLayerType(View.LAYER_TYPE_HARDWARE, null);
    } else {
      setLayerType(previousLayerType, null);
    }
    protectedLayer = protect;
  }

  @Override
  public ActionMode startActionMode(ActionMode.Callback callback) {
    return startActionMode(callback, ActionMode.TYPE_PRIMARY);
  }

  @Override
  public ActionMode startActionMode(ActionMode.Callback callback, int type) {
    return super.startActionMode(new ActionMode.Callback2() {
      private boolean holdsLayer;

      @Override
      public boolean onCreateActionMode(ActionMode mode, Menu menu) {
        activeSelections++;
        updateLayer();
        holdsLayer = true;
        boolean accepted = false;
        try {
          accepted = callback.onCreateActionMode(mode, menu);
          return accepted;
        } finally {
          if (!accepted) releaseLayer();
        }
      }

      @Override
      public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
        return callback.onPrepareActionMode(mode, menu);
      }

      @Override
      public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
        return callback.onActionItemClicked(mode, item);
      }

      @Override
      public void onGetContentRect(ActionMode mode, View view, Rect rect) {
        if (callback instanceof ActionMode.Callback2) {
          // SAFETY: the content-rectangle callback is guarded by its runtime type.
          ((ActionMode.Callback2) callback).onGetContentRect(mode, view, rect);
        } else {
          super.onGetContentRect(mode, view, rect);
        }
      }

      @Override
      public void onDestroyActionMode(ActionMode mode) {
        try {
          callback.onDestroyActionMode(mode);
        } finally {
          releaseLayer();
        }
      }

      private void releaseLayer() {
        if (!holdsLayer) return;
        holdsLayer = false;
        activeSelections--;
        updateLayer();
      }
    }, type);
  }
}

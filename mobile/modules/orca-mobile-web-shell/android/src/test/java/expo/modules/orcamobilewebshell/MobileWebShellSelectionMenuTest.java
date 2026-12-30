package expo.modules.orcamobilewebshell;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class MobileWebShellSelectionMenuTest {
  @Test
  public void recognizesFrameworkChromiumAndLocalizedSelectAllItems() {
    assertTrue(MobileWebShellSelectionMenu.isSelectAll(4, 4, null, "Other", "Select all"));
    assertTrue(
        MobileWebShellSelectionMenu.isSelectAll(
            7, 4, "select_action_menu_select_all", "Other", "Select all"));
    assertTrue(MobileWebShellSelectionMenu.isSelectAll(7, 4, null, "全选", "全选"));
    assertFalse(MobileWebShellSelectionMenu.isSelectAll(7, 4, null, "复制", "全选"));
  }

  @Test
  public void consumesOnlyConfirmedChatSelectAll() {
    assertTrue(MobileWebShellSelectionMenu.handlesSelectAll(true, true));
    assertFalse(MobileWebShellSelectionMenu.handlesSelectAll(false, true));
    assertFalse(MobileWebShellSelectionMenu.handlesSelectAll(true, false));
  }
}

package expo.modules.orcamobilewebshell;

final class MobileWebShellSelectionMenu {
  private static final String CHROMIUM_SELECT_ALL_RESOURCE = "select_action_menu_select_all";

  static boolean isSelectAll(
      int itemId,
      int frameworkSelectAllId,
      String resourceEntryName,
      CharSequence itemTitle,
      CharSequence localizedSelectAllTitle) {
    return itemId == frameworkSelectAllId
        || CHROMIUM_SELECT_ALL_RESOURCE.equals(resourceEntryName)
        || (itemTitle != null
            && localizedSelectAllTitle != null
            && localizedSelectAllTitle.length() > 0
            && localizedSelectAllTitle.toString().contentEquals(itemTitle));
  }

  static boolean handlesSelectAll(boolean hasNativeChatBoundary, boolean isSelectAll) {
    return hasNativeChatBoundary && isSelectAll;
  }

  private MobileWebShellSelectionMenu() {}
}

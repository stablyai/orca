{
  "targets": [
    {
      "target_name": "orca_clipboard_text",
      "sources": ["clipboard-text.m"],
      "xcode_settings": {
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "MACOSX_DEPLOYMENT_TARGET": "11.0",
        "OTHER_LDFLAGS": ["-framework AppKit", "-framework ImageIO"]
      }
    }
  ]
}

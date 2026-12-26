{
  "targets": [
    {
      "target_name": "orca_location_access",
      "sources": ["location-access.m"],
      "xcode_settings": {
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "MACOSX_DEPLOYMENT_TARGET": "11.0",
        "OTHER_LDFLAGS": ["-framework AppKit", "-framework CoreLocation", "-framework Foundation"]
      }
    }
  ]
}

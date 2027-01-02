{
  "targets": [
    {
      "target_name": "orca_windows_security",
      "sources": ["src/addon.cc", "src/connection-owner.cc", "src/contained-file-read.cc", "src/drive-connection.cc", "src/isolated-spawn.cc", "src/process-resources.cc"],
      "libraries": ["advapi32.lib", "crypt32.lib", "iphlpapi.lib", "mpr.lib", "ntdll.lib", "ws2_32.lib"],
      "include_dirs": ["<!(node -p \"require('node-addon-api').include_dir\")"],
      # Why swallow: an async completion that lands while a worker thread's env tears down cannot
      # throw, and node-addon-api would otherwise napi_fatal_error the whole process (#56967).
      "defines": [
        "NAPI_VERSION=8",
        "NAPI_DISABLE_CPP_EXCEPTIONS",
        "NODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS",
        "UNICODE",
        "_UNICODE"
      ],
      "msvs_settings": {
        "VCCLCompilerTool": { "ExceptionHandling": 0 }
      },
      "conditions": [
        ["OS!='win'", { "sources": [] , "type": "none" }]
      ]
    }
  ]
}

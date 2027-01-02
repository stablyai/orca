{
  "targets": [
    {
      "target_name": "orca_windows_notifications",
      "sources": ["src/addon.cc"],
      "include_dirs": ["<!(node -p \"require('node-addon-api').include_dir\")"],
      "defines": ["NAPI_VERSION=8", "NAPI_DISABLE_CPP_EXCEPTIONS", "UNICODE", "_UNICODE"],
      "msvs_settings": {
        "VCCLCompilerTool": { "ExceptionHandling": 0 }
      },
      "conditions": [
        ["OS=='win'", { "libraries": ["user32.lib"] }],
        ["OS!='win'", { "sources": [], "type": "none" }]
      ]
    }
  ]
}

import { buildSwiftCliHelper } from './swift-cli-helper-macos.mjs'

buildSwiftCliHelper({
  nativeDir: 'gemini-app-macos',
  executable: 'orca-gemini-app',
  argv: process.argv.slice(2)
})

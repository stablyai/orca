// The runtime functions @pierre/diffs takes from the package root, whose module loads its WASM at import; this window uses core and its own loader.
export {
  LiveTokenizer,
  codeToTokens,
  isSupportedLanguage,
  registerLanguages
} from '@pierre/highlights/core'

// Main-process dependencies compiled into the bundle instead of loaded from node_modules.
export const BUNDLED_MAIN_DEPENDENCIES = new Set([
  // Keep the pure-JS preview decoder and its dependency versions inside the worker bundle.
  '@jimp/core',
  '@jimp/js-jpeg',
  '@jimp/js-png',
  '@jimp/plugin-resize',
  'stream-json',
  'stream-chain',
  '@xterm/headless',
  '@xterm/addon-serialize',
  'tldts',
  'smol-toml',
  'yaml',
  'fflate',
  'mime-types',
  'mime-db',
  // Linear save confirmation; bundled like orcad so packaging needs no extra node_modules.
  'unified',
  'remark-parse',
  'remark-gfm',
  'remark-cjk-friendly',
  'hast-util-from-html-isomorphic',
  // Windows NSIS copies app.asar before external resources; bootstrap must not race resources/node_modules.
  'zod',
  'semver',
  'chardet',
  // External i18next CJS contains an em-dash that forces V8 to allocate its entire 92 KB source as 180 KB UTF-16.
  'i18next',
  // Loaded via dynamic import() in pairing flows; bundling avoids shipping 29 CLI-only yargs/pngjs deps.
  'qrcode',
  // Cold Windows Defender scans each loose file on first read; ~1,250 files froze the window after paint.
  'electron-updater',
  'posthog-node',
  // Dictation's Traditional Chinese tables, loaded by import() on first use; packaging ships no extra node_modules.
  'opencc-js'
])

import { readFileSync } from 'node:fs'
import { defineConfig } from 'i18next-cli'

const output =
  process.env.ORCA_I18N_EXTRACTION_OUTPUT ?? 'tmp/localization-extraction/{{language}}.json'
// A JSON list of files to read instead of all of src/; see verify-localization-extraction.mjs.
const inputList = process.env.ORCA_I18N_EXTRACTION_INPUT_LIST

export default defineConfig({
  locales: ['en'],
  extract: {
    input: inputList
      ? JSON.parse(readFileSync(inputList, 'utf8'))
      : ['src/**/*.{js,jsx,ts,tsx,mts,cts}'],
    ignore: [
      '**/*.test.*',
      '**/*.spec.*',
      '**/__tests__/**',
      '**/__snapshots__/**',
      '**/assets/**',
      'src/packages/xterm/**'
    ],
    output,
    defaultNS: false,
    // searchKeywords() tuples are read by verify-localization-extraction.mjs instead.
    functions: ['t', '*.t', 'translate', 'translateMain'],
    useTranslationNames: ['useTranslation'],
    sort: true,
    removeUnusedKeys: true
  }
})

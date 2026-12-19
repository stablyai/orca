import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkPluginEditorEntry } from './plugin-editor-static-check'

it.each([
  {
    kind: 'relative import',
    html: `<script type="module">
import './dep%ZZ.js'
import './dep%25.js?raw=%ZZ#%ZZ'
</script>`,
    location: 'editor.html:2:9'
  },
  {
    kind: 'import map target',
    html: `<script type="importmap">{"imports":{"dep":"./dep%ZZ.js","valid":"./dep%25.js"}}</script>
<script type="module">
import 'dep'
import 'valid'
</script>`,
    location: 'editor.html:3:9'
  }
])(
  'reports a malformed escape in a native $kind and checks the next import',
  async ({ html, location }) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-editor-check-'))
    try {
      writeFileSync(join(root, 'editor.html'), html)
      writeFileSync(join(root, 'dep%.js'), 'export {}')
      const { files, issues } = await checkPluginEditorEntry(root, 'editor.html')
      expect(files).toEqual(['dep%.js', 'editor.html'])
      expect(issues).toEqual([
        { code: 'editor_import', location, message: expect.stringContaining('./dep%ZZ.js') }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

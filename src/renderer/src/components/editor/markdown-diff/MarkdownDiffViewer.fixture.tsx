import { setRendererUiLanguage } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DiffSectionHeader } from '../diff/sections/DiffSectionHeader'
import MarkdownDiffViewer from './MarkdownDiffViewer'

const ORIGINAL_MARKDOWN = `---
title: Release Checklist
owner: Platform
---

# Release Checklist

Use this guide before cutting a desktop release for macOS only.

## Pre-flight Checks

- Run \`pnpm lint\` and \`pnpm typecheck\`
- Verify installer signing on macOS
- Update the [release runbook](https://example.com/runbook/v1)

| Platform | Artifact | Status |
| --- | --- | --- |
| macOS | \`.dmg\` | Ready |
| Linux | \`.AppImage\` | Pending |

\`\`\`bash
pnpm build:mac
\`\`\`

Legacy note: manual notarization upload is still required.
`

const MODIFIED_MARKDOWN = `---
title: Release Checklist
owner: Release Engineering
---

# Release Checklist

Use this guide before cutting a desktop release for macOS, Linux, and Windows.

> [!TIP]
> Automated release checks now verify checksums and notarization automatically.

## Pre-flight Checks

- Run \`pnpm check:changed\` before tagging
- Verify installer signing on macOS and Windows
- Update the [release runbook](https://example.com/runbook/v2)

| Platform | Artifact | Status |
| --- | --- | --- |
| macOS | \`.dmg\` | Ready |
| Linux | \`.AppImage\` | Ready |
| Windows | \`.exe\` | Ready |

\`\`\`bash
pnpm build:release
\`\`\`
`

const store = {
  settings: {
    ...getDefaultSettings('/home/fixture'),
    language: 'en'
  }
}

async function setupEnglishLocale(): Promise<void> {
  await setRendererUiLanguage('en')
}

export const singleFileRenderedDiff = defineFixture({
  width: 1120,
  store,
  setup: setupEnglishLocale,
  render: () => (
    <div className="h-[680px] border border-border bg-editor-surface">
      <MarkdownDiffViewer
        originalContent={ORIGINAL_MARKDOWN}
        modifiedContent={MODIFIED_MARKDOWN}
        filePath="/Users/demo/project/docs/release-checklist.md"
        layout="fill"
      />
    </div>
  )
})

export const combinedDiffSection = defineFixture({
  width: 1120,
  store,
  setup: setupEnglishLocale,
  render: () => (
    <div className="border border-border bg-editor-surface">
      <DiffSectionHeader
        path="docs/release-checklist.md"
        dirty={false}
        collapsed={false}
        added={14}
        removed={8}
        onToggle={() => {}}
        onOpenSection={() => {}}
        openSectionTitle="Open in editor"
        markdownDiffView={{ mode: 'rendered', onChange: () => {} }}
      />
      <MarkdownDiffViewer
        originalContent={ORIGINAL_MARKDOWN}
        modifiedContent={MODIFIED_MARKDOWN}
        filePath="/Users/demo/project/docs/release-checklist.md"
        layout="intrinsic"
      />
    </div>
  )
})

export const rawSourceComparison = defineFixture({
  width: 1120,
  store,
  setup: setupEnglishLocale,
  render: () => (
    <div className="border border-border bg-editor-surface">
      <DiffSectionHeader
        path="docs/release-checklist.md"
        dirty={false}
        collapsed={false}
        added={14}
        removed={8}
        onToggle={() => {}}
        onOpenSection={() => {}}
        openSectionTitle="Open in editor"
        markdownDiffView={{ mode: 'source', onChange: () => {} }}
      />
      <div className="grid grid-cols-2 font-mono text-xs leading-5 text-foreground">
        <pre className="overflow-x-auto border-r border-border p-4 whitespace-pre-wrap">
          {ORIGINAL_MARKDOWN}
        </pre>
        <pre className="overflow-x-auto p-4 whitespace-pre-wrap">{MODIFIED_MARKDOWN}</pre>
      </div>
    </div>
  )
})

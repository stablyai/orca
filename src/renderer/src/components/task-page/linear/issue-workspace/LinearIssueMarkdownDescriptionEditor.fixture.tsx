import { getScreenSubmitShortcutLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { LinearIssueMarkdownDescriptionEditor } from './LinearIssueMarkdownDescriptionEditor'

const WIDE_TABLE = `Set these before the first deploy.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| NEXT_PUBLIC_ANALYTICS_ENDPOINT | yes | none | Where the client sends events |
| WORKSPACE_SNAPSHOT_RETENTION_DAYS | no | 30 | How long snapshots are kept |
`

/** Scrolled to the last column of a table that is wider than the editor. */
export const wideTable = defineFixture({
  width: 420,
  render: () => (
    <LinearIssueMarkdownDescriptionEditor
      value={WIDE_TABLE}
      onChange={() => {}}
      onSave={() => {}}
      density="drawer"
      disabled={false}
      submitShortcutLabel={getScreenSubmitShortcutLabel()}
    />
  ),
  interact: (frame) => {
    frame.querySelector('.linear-issue-markdown-scroll')?.scrollTo({ left: 1000 })
  }
})

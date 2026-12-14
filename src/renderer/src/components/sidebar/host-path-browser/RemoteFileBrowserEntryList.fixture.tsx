import { createRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RemoteFileBrowserEntryList } from './RemoteFileBrowserEntryList'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/fixtures/2024_q3_exports'

const base = {
  loading: false,
  error: null,
  entries: [],
  displayEntries: [],
  activeIndex: -1,
  listboxId: 'remote-file-browser',
  filter: '',
  preview: null,
  isPreviewActive: false,
  inputRef: createRef<HTMLInputElement>(),
  handleRowClick: () => {},
  handleRowDoubleClick: () => {}
}

// Long paths in the listing error and the empty-folder preview wrap inside the dialog.
export const longPathError = defineFixture({
  width: 464,
  render: () => (
    <RemoteFileBrowserEntryList
      {...base}
      error={`ENOENT: no such file or directory, scandir '${LONG_PATH}'`}
    />
  )
})

export const longPathEmpty = defineFixture({
  width: 464,
  render: () => (
    <RemoteFileBrowserEntryList
      {...base}
      isPreviewActive
      preview={{ resolvedPath: LONG_PATH, entries: [], filter: '', error: null, loading: false }}
    />
  )
})

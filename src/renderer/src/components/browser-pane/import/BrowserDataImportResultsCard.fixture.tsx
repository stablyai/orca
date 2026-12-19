import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BrowserDataImportResultsCard } from './BrowserDataImportResultsCard'

const PROFILE_DIR = '/Users/alex/Library/Application Support/Google/Chrome/Default'
const LOG_PATH =
  '/Users/alex/Library/Application Support/Orca/logs/browser-cookie-import-2026-12-13T05-41-02.log'

// Import failures quote the profile database or log file path; they must wrap inside the dialog.
export const longPathErrors = defineFixture({
  width: 420,
  render: () => (
    <BrowserDataImportResultsCard
      historyMergedCount={null}
      results={{
        passwords: {
          status: 'error',
          imported: 0,
          duplicates: 0,
          conflicts: 0,
          invalid: 0,
          undecryptable: 0,
          error: `Could not read ${PROFILE_DIR}/Login Data: database is locked`
        },
        cookies: {
          status: 'error',
          importedCookies: 0,
          skippedCookies: 0,
          error: `Could not import cookies from Google Chrome: database is busy. Details were written to ${LOG_PATH}.`
        },
        history: {
          status: 'error',
          importedCount: 0,
          skippedCount: 0,
          error: `Could not read ${PROFILE_DIR}/History: database is locked`
        },
        extensions: {
          status: 'error',
          installedCount: 0,
          alreadyInstalledCount: 0,
          installedNames: [],
          skippedItems: [
            {
              id: 'cjpalhdlnbpafiamejdnhcphjbkeiagm',
              name: 'uBlock Origin',
              reason:
                "EACCES: permission denied, mkdir 'C:\\Users\\alex\\AppData\\Roaming\\Orca\\browser-extension-staging\\cjpalhdlnbpafiamejdnhcphjbkeiagm'"
            }
          ],
          error: `ENOENT: no such file or directory, open '${PROFILE_DIR}/Extensions/fmkadmapgofadopljbjfkapdkoienihi/manifest.json'`
        }
      }}
    />
  )
})

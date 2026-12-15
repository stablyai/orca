import type { GoogleApi, GoogleWrite } from './google-api-client'

export function sheetEditFixture(
  tabs = [
    { sheetId: 0, title: 'Archive', gridProperties: { rowCount: 20, columnCount: 8 } },
    { sheetId: 42, title: "Q4's 数据", gridProperties: { rowCount: 50, columnCount: 30 } }
  ]
) {
  const writes: GoogleWrite[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected read'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) =>
      read({
        spreadsheetId: 'sheets-edit-fixture',
        properties: { title: 'Quarterly' },
        sheets: tabs.map((properties) => ({ properties }))
      }),
    send: async (_service, write, read) => {
      writes.push(write)
      const result = read({
        spreadsheetId: 'sheets-edit-fixture',
        clearedRange: "'Q4''s 数据'!B2:AA10",
        replies: [{}]
      })
      if (result === null) {
        throw new Error('Invalid fixture response')
      }
      return result
    }
  }
  return { api, writes }
}

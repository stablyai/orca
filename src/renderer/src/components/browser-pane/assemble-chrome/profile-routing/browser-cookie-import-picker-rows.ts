export type BrowserCookieImportSource = {
  family: string
  /** Null for a browser that reported no profiles. */
  profile: string | null
}

type BrowserCookieImportPickerRow = {
  /** Unique within the picker; cmdk's highlight identity. */
  value: string
  label: string
  source: BrowserCookieImportSource
  /** Lowercased "browser profile", the text a search matches. */
  searchText: string
}

export type BrowserCookieImportPickerSection = {
  /** "Last used" is labelled by the picker, which translates it. */
  kind: 'last-used' | 'browser'
  /** Null where the section has no label: "Last used", and a browser whose one row already names it. */
  browserLabel: string | null
  key: string
  rows: BrowserCookieImportPickerRow[]
}

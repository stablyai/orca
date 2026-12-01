/** Desktop main installs the browser opener. Headless hosts leave it unset. */
let openLoginUrl: ((url: string) => Promise<void>) | null = null

export function setCursorLoginBrowser(open: (url: string) => Promise<void>): void {
  openLoginUrl = open
}

export function openCursorLoginUrl(url: string): Promise<void> {
  if (!openLoginUrl) {
    return Promise.reject(new Error('Cursor sign-in did not finish.'))
  }
  return openLoginUrl(url)
}

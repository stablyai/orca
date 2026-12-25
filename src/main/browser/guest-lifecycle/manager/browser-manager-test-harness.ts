import { vi } from 'vitest'

export const rendererWebContentsId = 5001

export function createDownloadItem(
  overrides: Partial<Electron.DownloadItem> = {}
): Electron.DownloadItem {
  return {
    setSavePath: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    cancel: vi.fn(),
    getFilename: vi.fn(() => 'report.csv'),
    getTotalBytes: vi.fn(() => 2048),
    getMimeType: vi.fn(() => 'text/csv'),
    getURL: vi.fn(() => 'https://example.com/report.csv'),
    getReceivedBytes: vi.fn(() => 0),
    ...overrides
  } as unknown as Electron.DownloadItem
}

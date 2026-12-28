// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { loadRendererUiLanguage, setRendererUiLanguage } from '@/i18n/i18n'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

const initialState = useAppStore.getState()
Object.assign(window, { IS_REACT_ACT_ENVIRONMENT: true })
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await loadRendererUiLanguage('en')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.replaceChildren()
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
})

function entry(
  id: string,
  phase: RemoteServerUpdateEntry['phase'],
  progress: number | null = null
): RemoteServerUpdateEntry {
  return {
    environmentId: id,
    name: id,
    phase,
    currentVersion: '1.4.313',
    targetVersion: '1.4.324',
    progress,
    runtimeId: `rt-${id}`,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: { automatic: true, installMode: 'interactive', reason: 'available' },
    error: phase === 'failed' ? 'Update server unreachable' : null
  }
}

async function mountDialog(): Promise<void> {
  await act(async () => {
    root.render(createElement(RemoteServerUpdateDialog))
  })
}

function rowFor(rowName: string): HTMLElement {
  const name = [...document.querySelectorAll('span')].find((el) => el.textContent === rowName)
  const row = name?.parentElement?.parentElement?.parentElement
  if (!row) {
    throw new Error(`Missing row for ${rowName}`)
  }
  return row
}

function rowButton(rowName: string, label: string): HTMLButtonElement {
  const button = [...rowFor(rowName).querySelectorAll('button')].find(
    (el) => el.textContent?.trim() === label
  )
  if (!button) {
    throw new Error(`Missing ${label} button for ${rowName}`)
  }
  return button
}

it('keeps B update and retry clickable while A downloads and guards A against re-entry', async () => {
  const startRemoteServerUpdates = vi.fn(async (..._args: unknown[]) => undefined)
  useAppStore.setState({
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdatesChecking: false,
    remoteServerUpdatesRunning: true,
    remoteServerUpdatesCheckRevision: 1,
    remoteServerUpdates: new Map([
      ['officemini', entry('officemini', 'downloading', 2)],
      ['homemini', entry('homemini', 'failed')],
      ['instabox', entry('instabox', 'available')]
    ]),
    refreshRemoteServerUpdates: vi.fn(async (..._args: unknown[]) => undefined),
    startRemoteServerUpdates
  } as never)

  await mountDialog()

  expect(document.body.textContent).toContain(
    'Updates run in the background. Closing or minimizing this window does not interrupt them; reopen it to keep viewing progress.'
  )
  expect(rowFor('officemini').querySelectorAll('button')).toHaveLength(0)

  const retryB = rowButton('homemini', 'Retry')
  const updateB = rowButton('instabox', 'Update server')
  expect(retryB.disabled).toBe(false)
  expect(updateB.disabled).toBe(false)
  expect(rowFor('officemini').textContent).toContain('Downloading… 2%')

  await act(async () => {
    retryB.click()
    updateB.click()
  })
  expect(startRemoteServerUpdates).toHaveBeenCalledTimes(2)
  expect(startRemoteServerUpdates.mock.calls[0]?.[0]).toEqual(['homemini'])
  expect(startRemoteServerUpdates.mock.calls[1]?.[0]).toEqual(['instabox'])
})

it('restores running progress after closing and reopening and renders the Chinese hint', async () => {
  await setRendererUiLanguage('zh')
  useAppStore.setState({
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdatesRunning: true,
    remoteServerUpdatesCheckRevision: 1,
    remoteServerUpdates: new Map([
      ['officemini', entry('officemini', 'downloading', 42)],
      ['homemini', entry('homemini', 'failed')]
    ]),
    refreshRemoteServerUpdates: vi.fn(async (..._args: unknown[]) => undefined),
    startRemoteServerUpdates: vi.fn(async (..._args: unknown[]) => undefined)
  } as never)

  await mountDialog()
  expect(document.body.textContent).toContain('正在下载… 42%')
  expect(document.body.textContent).toContain(
    '更新在后台进行：关闭或最小化此窗口不会中断更新，重新打开可继续查看进度。'
  )

  await act(async () => {
    useAppStore.getState().setRemoteServerUpdateDialogOpen(false)
  })
  await act(async () => root.unmount())
  root = createRoot(container)
  expect(useAppStore.getState().remoteServerUpdates.get('officemini')?.progress).toBe(42)

  await act(async () => {
    useAppStore.getState().setRemoteServerUpdateDialogOpen(true)
  })
  await mountDialog()
  expect(document.body.textContent).toContain('正在下载… 42%')
  expect(rowButton('homemini', '重试').disabled).toBe(false)
  expect(rowFor('officemini').querySelectorAll('button')).toHaveLength(0)
})

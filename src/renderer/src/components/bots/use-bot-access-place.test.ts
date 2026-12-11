import { beforeEach, describe, expect, it, vi } from 'vitest'

let pairedWeb = false
vi.mock('@/app-shell/chrome/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => pairedWeb
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStoreWithHostStatuses: vi.fn()
}))
const botHostMachineName = vi.fn()
vi.mock('@/lib/bot-host-status', () => ({ botHostMachineName }))

const { placeFor, readBotAccessHost } = await import('./use-bot-access-place')
const { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } =
  await import('../../../../shared/execution-host/execution-host')
const english = (_key: string, fallback: string) => fallback
const server = toRuntimeExecutionHostId('env-1')

describe('placeFor: which sign-in sentence a signed-out answer gets', () => {
  beforeEach(() => {
    pairedWeb = false
  })

  it('names nothing for this computer', () => {
    expect(placeFor(LOCAL_EXECUTION_HOST_ID, null, english)).toMatchObject({
      computer: 'this computer',
      local: true,
      named: null
    })
  })

  it('names a paired host whose name is known', () => {
    expect(placeFor(server, 'm4 air', english)).toMatchObject({
      computer: 'm4 air',
      local: false,
      named: 'm4 air'
    })
  })

  it('names nothing when the paired host’s name is unknown or blank', () => {
    expect(placeFor(server, null, english).named).toBeNull()
    expect(placeFor(server, '  ', english).named).toBeNull()
  })

  it('names the server a paired web window runs on, not the computer showing the page', () => {
    pairedWeb = true
    expect(placeFor(LOCAL_EXECUTION_HOST_ID, 'studio', english)).toMatchObject({
      local: false,
      named: 'studio'
    })
    expect(placeFor(LOCAL_EXECUTION_HOST_ID, null, english).named).toBeNull()
  })
})

describe('readBotAccessHost: keeps local and unnamed remote hosts apart', () => {
  beforeEach(() => {
    pairedWeb = false
    botHostMachineName.mockReset()
    botHostMachineName.mockReturnValue(null)
  })

  it('marks the desktop local host as this-computer', () => {
    expect(readBotAccessHost(LOCAL_EXECUTION_HOST_ID)).toEqual({ kind: 'this-computer' })
  })

  it('keeps a remote host with no verified name as remote with null name', () => {
    expect(readBotAccessHost(server)).toEqual({ kind: 'remote', name: null })
    botHostMachineName.mockReturnValue('m4 air')
    expect(readBotAccessHost(server)).toEqual({ kind: 'remote', name: 'm4 air' })
  })

  it('keeps a paired web window’s local server as remote even when its name is unknown', () => {
    pairedWeb = true
    expect(readBotAccessHost(LOCAL_EXECUTION_HOST_ID)).toEqual({ kind: 'remote', name: null })
  })
})

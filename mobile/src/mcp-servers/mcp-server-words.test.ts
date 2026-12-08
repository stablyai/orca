import { describe, expect, it } from 'vitest'
import type { Translate } from '../i18n/mobile-i18n'
import { McpServerSchema } from './mcp-server-operations'
import {
  ALL_MCP_WORKSPACES,
  isAllMcpWorkspaces,
  isMcpWorkspaceOn,
  mcpWorkspacesValue,
  setMcpWorkspacesLater,
  toggleMcpWorkspace
} from './mcp-server-words'

const plainT: Translate = (_key, fallback, vars) =>
  (fallback ?? '').replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name] ?? ''))

// The phone writes these choices straight to the host; a wrong one turns a server on in a repo the user excluded.
describe('toggleMcpWorkspace', () => {
  it('picks only the tapped workspace from All, so later ones stay off', () => {
    expect(toggleMcpWorkspace(ALL_MCP_WORKSPACES, 'orca')).toEqual({
      later: false,
      on: ['orca'],
      off: []
    })
  })

  it('agrees with isAllMcpWorkspaces when off only contains deleted/unseen workspaces', () => {
    const names = new Map([
      ['orca', 'Orca'],
      ['app', 'App']
    ])
    const allWithDeletedOff = { later: true, on: [], off: ['deleted-uuid'] }
    expect(isAllMcpWorkspaces(allWithDeletedOff, names)).toBe(true)
    expect(toggleMcpWorkspace(allWithDeletedOff, 'orca', names)).toEqual({
      later: false,
      on: ['orca'],
      off: []
    })
  })

  it('keeps the choice for later workspaces and moves the key between on and off', () => {
    const allBut = { later: true, on: [], off: ['docs'] }
    const docsBack = toggleMcpWorkspace(allBut, 'docs')
    expect(docsBack).toEqual({ later: true, on: [], off: [] })
    const appOff = toggleMcpWorkspace(allBut, 'app')
    expect(appOff).toEqual({ later: true, on: [], off: ['docs', 'app'] })
    expect(isMcpWorkspaceOn(appOff, 'app')).toBe(false)

    const only = { later: false, on: ['orca'], off: [] }
    expect(toggleMcpWorkspace(only, 'orca')).toEqual({ later: false, on: [], off: [] })
    expect(toggleMcpWorkspace(only, 'app')).toEqual({ later: false, on: ['orca', 'app'], off: [] })
  })
})

describe('setMcpWorkspacesLater', () => {
  it('preserves each known workspace on/off state while flipping later', () => {
    const known = ['orca', 'docs', 'app']
    expect(setMcpWorkspacesLater(ALL_MCP_WORKSPACES, known, false)).toEqual({
      later: false,
      on: ['orca', 'docs', 'app'],
      off: []
    })
    expect(setMcpWorkspacesLater({ later: true, on: [], off: ['docs'] }, known, false)).toEqual({
      later: false,
      on: ['orca', 'app'],
      off: []
    })
    expect(setMcpWorkspacesLater({ later: false, on: ['orca'], off: [] }, known, true)).toEqual({
      later: true,
      on: [],
      off: ['docs', 'app']
    })
  })
})

describe('mcpWorkspacesValue', () => {
  it('filters deleted workspace keys out of row subtitles', () => {
    const names = new Map([['orca', 'Orca']])
    expect(isAllMcpWorkspaces({ later: true, on: [], off: ['deleted-uuid'] }, names)).toBe(true)
    expect(
      mcpWorkspacesValue({ later: true, on: [], off: ['deleted-uuid'] }, names, plainT, 'en')
    ).toBe('All')
    expect(
      mcpWorkspacesValue(
        { later: false, on: ['orca', 'folder:deleted-uuid'], off: [] },
        names,
        plainT,
        'en'
      )
    ).toBe('Orca')
    expect(
      mcpWorkspacesValue({ later: false, on: ['deleted-uuid'], off: [] }, names, plainT, 'en')
    ).toBe('None')
  })
})

describe('McpServerSchema', () => {
  it('parses keyMissing when true and ignores invalid values', () => {
    const base = {
      id: 'srv-1',
      name: 'ai-memory',
      detail: 'http://ai-memory:49374/mcp',
      transport: 'http',
      remote: false,
      agentsOff: [],
      workspaces: { later: true, on: [], off: [] },
      sharedProcess: false
    }
    expect(McpServerSchema.parse({ ...base, keyMissing: true }).keyMissing).toBe(true)
    expect(McpServerSchema.parse({ ...base, keyMissing: 'yes' }).keyMissing).toBeUndefined()
  })
})

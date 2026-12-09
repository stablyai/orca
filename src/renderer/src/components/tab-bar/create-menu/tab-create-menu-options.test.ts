import { describe, expect, it } from 'vitest'
import {
  buildTabCreateMenuOptions,
  findMatchingTabCreateMenuOptions,
  type TabCreateMenuOption,
  type TabCreateMenuOptionsContext
} from './tab-create-menu-options'
import { resolveTabCreateMenuGitGraphState } from './tab-create-menu-git-graph'

function matchingIds(query: string, options: readonly TabCreateMenuOption[]): string[] {
  return findMatchingTabCreateMenuOptions(query, options).map((option) => option.id)
}

const BASE_CONTEXT: TabCreateMenuOptionsContext = {
  hasNewBrowser: true,
  hasNewMarkdown: true,
  hasOpenMarkdown: false,
  hasSimulator: false,
  simulatorIsGoTo: false,
  terminalOnly: false
}

describe('buildTabCreateMenuOptions git-graph gating and search', () => {
  it('builds a searchable Git Graph option when available and matches expected keywords', () => {
    const options = buildTabCreateMenuOptions({
      ...BASE_CONTEXT,
      hasGitGraph: true
    })
    const gitGraph = options.find((option) => option.id === 'git-graph')
    expect(gitGraph).toMatchObject({
      id: 'git-graph',
      kind: 'git-graph',
      label: 'Git Graph'
    })
    expect(gitGraph?.disabled).toBeUndefined()
    expect(gitGraph?.disabledReason).toBeUndefined()

    for (const query of ['git graph', 'git log', 'history', 'commits', 'graph']) {
      expect(matchingIds(query, options)).toContain('git-graph')
    }
  })

  it('omits Git Graph when unavailable or in terminal-only mode', () => {
    expect(
      buildTabCreateMenuOptions({ ...BASE_CONTEXT, hasGitGraph: false }).some(
        (option) => option.id === 'git-graph'
      )
    ).toBe(false)
    expect(
      buildTabCreateMenuOptions({ ...BASE_CONTEXT, hasGitGraph: true, terminalOnly: true })
    ).toEqual([])
  })

  it('preserves disabled state and host update reason when the remote host lacks capability', () => {
    const options = buildTabCreateMenuOptions({
      ...BASE_CONTEXT,
      hasGitGraph: true,
      gitGraphDisabled: true,
      gitGraphDisabledReason: 'Update Orca on remote-box to open the Git Graph'
    })
    expect(options.find((option) => option.id === 'git-graph')).toMatchObject({
      id: 'git-graph',
      kind: 'git-graph',
      disabled: true,
      disabledReason: 'Update Orca on remote-box to open the Git Graph'
    })
  })
})

describe('resolveTabCreateMenuGitGraphState', () => {
  const updateMessage = () => 'Update Orca on dev-host to open the Git Graph'

  it('hides Git Graph for folder workspaces, floating panel, and terminal-only menus', () => {
    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: false,
        support: null,
        terminalOnly: false,
        floatingPanel: false,
        updateMessage
      })
    ).toEqual({ visible: false, disabled: false, disabledTooltip: undefined })

    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: true,
        support: true,
        terminalOnly: true,
        floatingPanel: false,
        updateMessage
      })
    ).toEqual({ visible: false, disabled: false, disabledTooltip: undefined })

    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: true,
        support: true,
        terminalOnly: false,
        floatingPanel: true,
        updateMessage
      })
    ).toEqual({ visible: false, disabled: false, disabledTooltip: undefined })
  })

  it('enables Git Graph when supported, and disables with the host update tooltip only when unsupported', () => {
    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: true,
        support: true,
        terminalOnly: false,
        floatingPanel: false,
        updateMessage
      })
    ).toEqual({ visible: true, disabled: false, disabledTooltip: undefined })

    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: true,
        support: false,
        terminalOnly: false,
        floatingPanel: false,
        updateMessage
      })
    ).toEqual({
      visible: true,
      disabled: true,
      disabledTooltip: 'Update Orca on dev-host to open the Git Graph'
    })

    expect(
      resolveTabCreateMenuGitGraphState({
        hasScope: true,
        support: null,
        terminalOnly: false,
        floatingPanel: false,
        updateMessage
      })
    ).toEqual({ visible: true, disabled: true, disabledTooltip: undefined })
  })
})

describe('findMatchingTabCreateMenuOptions', () => {
  it('matches a translated label or keyword typed in its own script', () => {
    const options: TabCreateMenuOption[] = [
      {
        id: 'new-terminal',
        kind: 'new-terminal',
        label: '새로운 터미널',
        keywords: ['터미널', 'shell']
      },
      {
        id: 'new-browser',
        kind: 'new-browser',
        label: '새 브라우저 탭',
        keywords: ['브라우저', '웹']
      }
    ]
    expect(matchingIds('터미널', options)).toEqual(['new-terminal'])
    expect(matchingIds('브라우', options)).toEqual(['new-browser'])
  })

  it('matches a Turkish query typed with an uppercase dotted I', () => {
    const options: TabCreateMenuOption[] = [
      {
        id: 'new-simulator',
        kind: 'new-simulator',
        label: 'Yeni Mobil Emülatör',
        keywords: ['mobil', 'iphone']
      }
    ]
    expect(matchingIds('MOBİL', options)).toEqual(['new-simulator'])
    expect(matchingIds('İPHONE', options)).toEqual(['new-simulator'])
  })

  it('matches an accented query pasted in decomposed form', () => {
    const options: TabCreateMenuOption[] = [
      {
        id: 'new-simulator',
        kind: 'new-simulator',
        label: 'Nouvel émulateur mobile',
        keywords: ['émulateur']
      }
    ]
    expect(matchingIds('e\u0301mulateur', options)).toEqual(['new-simulator'])
  })
})

import { describe, expect, it } from 'vitest'
import {
  buildTabCreateMenuOptions,
  findMatchingTabCreateMenuOptions,
  type TabCreateMenuOption
} from './tab-create-menu-options'

function matchingIds(query: string, options: readonly TabCreateMenuOption[]): string[] {
  return findMatchingTabCreateMenuOptions(query, options).map((option) => option.id)
}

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

  it('recomposes the marks left on a dotted i once its dot is dropped', () => {
    const options: TabCreateMenuOption[] = [
      { id: 'new-terminal', kind: 'new-terminal', label: 'Ki\u0307\u0301lo', keywords: [] }
    ]
    expect(matchingIds('k\u00edlo', options)).toEqual(['new-terminal'])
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

  it('matches a Windows shell by its executable name when its label is translated', () => {
    const options = buildTabCreateMenuOptions({
      hasNewBrowser: false,
      hasNewMarkdown: false,
      hasOpenMarkdown: false,
      hasSimulator: false,
      simulatorIsGoTo: false,
      terminalOnly: false,
      windowsShellEntries: [
        { label: 'PowerShell', shell: 'powershell.exe' },
        { label: 'Komut İstemi', shell: 'cmd.exe' }
      ]
    })
    expect(matchingIds('cmd', options)).toEqual(['new-terminal-shell:cmd.exe'])
    expect(matchingIds('exe', options)).toEqual([])
    expect(matchingIds('x', options)).toEqual([])
  })
})

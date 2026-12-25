// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { cancelMiddleClickAutoscroll } from '@/hooks/app-commands/middle-click-autoscroll'
import { useTerminalPrimarySelectionActions } from './use-terminal-primary-selection-actions'

describe('terminal middle-click autoscroll ownership', () => {
  afterEach(() => {
    cancelMiddleClickAutoscroll()
    document.body.innerHTML = ''
  })

  async function setup() {
    const terminal = new Terminal({ rows: 5, cols: 10, scrollback: 100 })
    await new Promise<void>((resolve) =>
      terminal.write('one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix', resolve)
    )
    const terminalElement = document.createElement('div')
    terminalElement.className = 'xterm'
    const content = document.createElement('div')
    terminalElement.appendChild(content)
    const container = document.createElement('div')
    container.appendChild(terminalElement)
    // Split chrome is a sibling of the pane container, not inside it or the xterm.
    const splitChrome = document.createElement('div')
    document.body.append(container, splitChrome)
    Object.defineProperty(terminal, 'element', { value: terminalElement, configurable: true })
    Object.defineProperty(terminalElement, 'clientHeight', { value: 100, configurable: true })

    const pane = { id: 'pane-1', leafId: 'leaf-1', container, terminal }
    const manager = {
      getPanes: () => [pane],
      getActivePane: () => pane
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub exposes only the pane lookup the hook reads.
    const managerRef = { current: manager as never }
    const view = renderHook(
      () =>
        // oxlint-disable typescript/consistent-type-assertions -- SAFETY: stubs carry only the group fields the hook reads.
        useTerminalPrimarySelectionActions({
          tabSurface: { tabId: 'tab-1' } as never,
          paneHost: { managerRef, paneTransportsRef: { current: new Map() } } as never,
          errors: { setTerminalError: () => {} } as never,
          preferences: { settingsRef: { current: null } } as never
        })
      // oxlint-enable typescript/consistent-type-assertions
    )

    let prevented = 0
    const middleDown = (target: Element): void => {
      const event = {
        button: 1,
        target,
        clientX: 10,
        clientY: 10,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        nativeEvent: new MouseEvent('mousedown', { button: 1, bubbles: true }),
        preventDefault: () => {
          prevented += 1
        },
        stopPropagation: () => {}
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub carries only the fields the handler reads.
      view.result.current.handlePrimarySelectionMiddleMouseDown(event as never)
    }

    return {
      terminal,
      terminalElement,
      content,
      splitChrome,
      middleDown,
      prevented: () => prevented
    }
  }

  const indicator = (): Element | null =>
    document.querySelector('[data-middle-click-autoscroll-indicator]')

  it('does not let a press on split chrome start autoscroll on the fallback pane', async () => {
    const { middleDown, prevented, splitChrome, terminal } = await setup()
    try {
      middleDown(splitChrome)
      expect(prevented()).toBe(0)
      expect(indicator()).toBeNull()
    } finally {
      terminal.dispose()
    }
  })

  it('starts autoscroll for a press inside the pane xterm element', async () => {
    const { middleDown, prevented, content, terminal } = await setup()
    try {
      middleDown(content)
      expect(prevented()).toBe(1)
      expect(indicator()).not.toBeNull()
    } finally {
      terminal.dispose()
    }
  })
})

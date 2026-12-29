import vm from 'node:vm'
import { expect, it } from 'vitest'
import { timeInput } from './fleet-gate-clocks.mjs'

it('clocks a canvas terminal echo only after xterm renders the cell, including a scrolling wrap', async () => {
  for (const mode of ['ordinary', 'scroll', 'trim']) {
    const wrap = mode !== 'ordinary'
    const scroll = mode === 'scroll'
    let checkFrame
    let keydown
    let render
    let rendered = false
    let hitBeforeRender = false
    let hitAfterRender = false
    const screen = { getBoundingClientRect: () => ({ x: 0, y: 0, width: 20, height: 20 }) }
    const element = {
      closest: () => ({ dataset: { terminalOverlayTabId: 'tab' } }),
      querySelector: (selector) => (selector === '.xterm-screen' ? screen : null),
      checkVisibility: () => true,
      contains: () => true
    }
    const buffer = {
      baseY: 4,
      cursorY: 1,
      cursorX: wrap ? 2 : 1,
      viewportY: 4,
      getLine: (line) => ({
        getCell: (col) => ({
          getChars: () => (line === (scroll ? 6 : 5) && col === (wrap ? 0 : 1) ? 'x' : '')
        })
      })
    }
    const terminal = {
      element,
      rows: 2,
      cols: 2,
      buffer: { active: buffer },
      onRender(listener) {
        render = listener
        return {
          dispose() {
            render = undefined
          }
        }
      }
    }
    const page = {
      evaluateHandle(fn, target) {
        const clock = vm.runInNewContext(`(${fn})(target)`, {
          target,
          window: {
            __paneManagers: new Map([['tab', { getPanes: () => [{ terminal }] }]]),
            addEventListener: (_, listener) => {
              keydown = listener
            },
            removeEventListener() {}
          },
          document: {
            activeElement: { closest: () => element },
            createRange: () => ({}),
            elementFromPoint(x, y) {
              expect([x, y]).toEqual([wrap ? 5 : 15, 15])
              hitBeforeRender ||= !rendered
              hitAfterRender ||= rendered
              return element
            }
          },
          requestAnimationFrame: (callback) => {
            checkFrame = callback
          },
          cancelAnimationFrame() {},
          setTimeout,
          clearTimeout,
          performance
        })
        return { evaluate: async (callback) => callback(clock), dispose() {} }
      }
    }
    const elapsed = await timeInput(page, { kind: 'terminal', key: 'x' }, () => {
      keydown({ key: 'x', timeStamp: performance.now() })
      buffer.cursorX = wrap ? 1 : 2
      if (scroll) {
        buffer.baseY++
        buffer.viewportY++
      }
      checkFrame()
      checkFrame()
      rendered = true
      render({ start: 1, end: 1 })
      checkFrame()
      checkFrame()
    })
    expect(elapsed).toBeGreaterThanOrEqual(0)
    expect(hitBeforeRender).toBe(false)
    expect(hitAfterRender).toBe(true)
    expect(render).toBeUndefined()
  }
})

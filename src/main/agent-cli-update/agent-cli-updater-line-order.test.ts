import { describe, expect, it } from 'vitest'
import { createUpdaterLineOrder } from './agent-cli-updater-line-order'
import { plainUpdaterOutput } from './agent-cli-updater-output'

describe('updater line order', () => {
  it('keeps an unfinished error that a redrawn line of the other stream follows', () => {
    const order = createUpdaterLineOrder(1024)
    order.note('stdout', 'Updating...')
    order.note('stderr', 'Error: access denied')
    order.note('stdout', '\rCleaning up...\n')

    const merged = order.merge('Updating...\rCleaning up...\n', 'Error: access denied')
    expect(plainUpdaterOutput(merged)).toBe('Error: access denied\nCleaning up...')
  })

  it('orders whole lines when the other stream writes inside a character', () => {
    const order = createUpdaterLineOrder(1024)
    order.note('stdout', Buffer.from([0xc3]))
    order.note('stderr', Buffer.from('Warning\n'))
    order.note('stdout', Buffer.from([0xa9, 0x0a]))

    expect(order.merge('é\n', 'Warning\n')).toBe('Warning\né')
  })

  it('keeps an early error when more of the other stream follows than is kept', () => {
    const order = createUpdaterLineOrder(8)
    order.note('stderr', 'Error\n')
    for (let line = 0; line < 20; line += 1) {
      order.note('stdout', `${line % 10}\n`)
    }

    expect(order.merge('6\n7\n8\n9\n', 'Error\n')).toBe('Error\n6\n7\n8\n9')
  })
})

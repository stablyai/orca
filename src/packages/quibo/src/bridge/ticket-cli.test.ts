import { describe, expect, it } from 'vitest'
import { createTicketCli } from './ticket-cli'

describe('ticket CLI arguments', () => {
  it('rejects anything but a ticket id before spawning', async () => {
    // A missing interpreter: reaching spawn would fail differently.
    const cli = createTicketCli({ engineRoot: '.', python: 'quibo-no-such-python' })
    for (const id of ['--help', '../ET-1', 'ET-1; rm -rf /', 'ET-1\n', 'et-1', '']) {
      await expect(cli.show(id)).rejects.toMatchObject({ kind: 'invalid-argument' })
    }
  })
})

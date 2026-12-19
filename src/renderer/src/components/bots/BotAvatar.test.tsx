// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotAvatar } from './BotAvatar'

const look = vi.hoisted(() => ({ src: null as string | null, fresh: null as string | null }))

vi.mock('./bot-avatar-image', () => ({
  useBotAvatarLook: () => ({ src: look.src, outfit: null, held: false }),
  readBotUploadSrc: async () => look.fresh
}))
vi.mock('./avatar-generation-requests', () => ({
  useBotPictureGenerating: () => false
}))

type AvatarBot = React.ComponentProps<typeof BotAvatar>['bot']

function bot(avatar: string | null): AvatarBot {
  return {
    id: 'bot-1',
    hostId: 'local',
    name: 'Ada',
    avatar,
    avatarColor: null,
    avatarOutfit: null
  }
}

function trigger(): HTMLButtonElement {
  return screen.getByRole('button', { name: "Ada's avatar, click to enlarge" })
}

beforeEach(() => {
  look.src = null
  look.fresh = null
})

afterEach(() => cleanup())

describe('enlargeable bot avatar', () => {
  it('opens the original picture on click, with the bot name, and Esc closes it returning focus', async () => {
    look.src = 'data:image/png;base64,TILE'
    look.fresh = 'data:image/png;base64,ORIGINAL'
    render(<BotAvatar bot={bot('upload:v1')} enlargeable />)
    const button = trigger()
    button.focus()
    fireEvent.click(button)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada')
    await vi.waitFor(() =>
      expect(dialog.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,ORIGINAL'
      )
    )
    const image = dialog.querySelector('img')
    expect(image?.getAttribute('alt')).toBe('Ada')
    expect(image?.className).toContain('object-contain')

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' })
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('the close button closes it, and the avatar click never reaches the row around it', async () => {
    look.src = 'data:image/png;base64,TILE'
    look.fresh = 'data:image/png;base64,ORIGINAL'
    const onRowClick = vi.fn()
    render(
      <div onClick={onRowClick}>
        <BotAvatar bot={bot('upload:v1')} enlargeable />
      </div>
    )
    const button = trigger()
    fireEvent.click(button)
    await screen.findByRole('dialog')
    expect(onRowClick).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('a mascot opens its large tile with the bot name', async () => {
    render(<BotAvatar bot={bot('mascot:A1')} enlargeable />)
    fireEvent.click(trigger())
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada')
    expect(dialog.querySelector('img')).not.toBeNull()
  })

  it('a missing picture falls back to the large initial with a hint, not a broken image', async () => {
    look.src = null
    look.fresh = null
    render(<BotAvatar bot={bot('upload:v1')} enlargeable />)
    fireEvent.click(trigger())
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Ada')
    expect(dialog.textContent).toContain('No picture available')
    expect(dialog.querySelector('img')).toBeNull()
  })

  it('an emoji avatar enlarges to the emoji fallback', async () => {
    render(<BotAvatar bot={bot('🚀')} enlargeable />)
    fireEvent.click(trigger())
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('🚀')
    expect(dialog.textContent).toContain('No picture available')
  })

  it('without enlargeable the avatar stays a plain tile (the picture-button surface)', () => {
    look.src = 'data:image/png;base64,TILE'
    render(<BotAvatar bot={bot('upload:v1')} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

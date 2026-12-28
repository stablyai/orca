// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PetCharacter } from './PetCharacter'
import type { ResolvedPet } from './use-resolved-pet'
import type { PetPointerInteraction } from './usePetPointerInteraction'

const NOOP = (): void => {}

function createInteraction(overrides: Partial<PetPointerInteraction> = {}): PetPointerInteraction {
  return {
    dragging: false,
    dragAnimation: null,
    hovering: false,
    dragGeneration: 0,
    handlers: {
      onPointerDown: NOOP,
      onPointerMove: NOOP,
      onPointerUp: NOOP,
      onPointerCancel: NOOP,
      onLostPointerCapture: NOOP,
      onPointerEnter: NOOP,
      onPointerLeave: NOOP
    },
    ...overrides
  }
}

const STATIC_IMAGE_PET: ResolvedPet = {
  url: 'pet://bundled.png',
  ready: true,
  sprite: null,
  detected: null
}

const SINGLE_FRAME_SPRITE_PET: ResolvedPet = {
  url: 'blob:single-frame',
  ready: true,
  sprite: {
    frameWidth: 32,
    frameHeight: 32,
    columns: 1,
    rows: 1,
    sheetWidth: 32,
    sheetHeight: 32,
    fps: 8,
    defaultAnimation: 'idle',
    animations: {
      idle: { row: 0, frames: 1 }
    }
  },
  detected: null
}

const MULTI_FRAME_SPRITE_PET: ResolvedPet = {
  url: 'blob:multi-frame',
  ready: true,
  sprite: {
    frameWidth: 32,
    frameHeight: 32,
    columns: 4,
    rows: 1,
    sheetWidth: 128,
    sheetHeight: 32,
    fps: 8,
    defaultAnimation: 'idle',
    animations: {
      idle: { row: 0, frames: 4 }
    }
  },
  detected: null
}

function stubReducedMotion(reduced: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string): MediaQueryList => {
    const matches = query === '(prefers-reduced-motion: reduce)' ? reduced : false
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: NOOP,
      removeEventListener: NOOP,
      addListener: NOOP,
      removeListener: NOOP,
      dispatchEvent: () => false
    }
  })
}

function getElements(container: HTMLElement): {
  wrapper: HTMLElement
  spriteFrame: HTMLElement | null
} {
  const wrapper = container.firstElementChild
  if (!(wrapper instanceof HTMLElement)) {
    throw new Error('Expected PetCharacter wrapper element')
  }
  const spriteFrame = wrapper.querySelector('div')
  return {
    wrapper,
    spriteFrame: spriteFrame instanceof HTMLElement ? spriteFrame : null
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PetCharacter bobMode', () => {
  it('bobs single-frame pets in auto mode and skips bobbing for multi-frame sprites', () => {
    stubReducedMotion(false)

    const staticRender = render(
      <PetCharacter
        pet={STATIC_IMAGE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
      />
    )
    expect(getElements(staticRender.container).wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite running'
    )
    staticRender.unmount()

    const singleFrameRender = render(
      <PetCharacter
        pet={SINGLE_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="auto"
      />
    )
    const singleFrameElements = getElements(singleFrameRender.container)
    expect(singleFrameElements.wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite running'
    )
    expect(singleFrameElements.spriteFrame?.style.animationPlayState).toBe('running')
    singleFrameRender.unmount()

    const multiFrameRender = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="auto"
      />
    )
    const multiFrameElements = getElements(multiFrameRender.container)
    expect(multiFrameElements.wrapper.style.animation).toBe('none')
    expect(multiFrameElements.spriteFrame?.style.animationPlayState).toBe('running')
  })

  it('bobs both single- and multi-frame pets in on mode when motion is allowed', () => {
    stubReducedMotion(false)

    const singleFrameRender = render(
      <PetCharacter
        pet={SINGLE_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="on"
      />
    )
    expect(getElements(singleFrameRender.container).wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite running'
    )
    singleFrameRender.unmount()

    const multiFrameRender = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="on"
      />
    )
    const multiFrameElements = getElements(multiFrameRender.container)
    expect(multiFrameElements.wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite running'
    )
    expect(multiFrameElements.spriteFrame?.style.animationPlayState).toBe('running')
  })

  it('pauses bobbing in on mode when prefers-reduced-motion is enabled', () => {
    stubReducedMotion(true)

    const { container } = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="on"
      />
    )
    const { wrapper, spriteFrame } = getElements(container)
    expect(wrapper.style.animation).toBe('pet-bob 1.2s ease-in-out infinite paused')
    expect(spriteFrame?.style.animationPlayState).toBe('paused')
  })

  it('pauses bobbing in on mode while dragging', () => {
    stubReducedMotion(false)

    const stationaryGrab = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction({ dragging: true, dragAnimation: null })}
        bobMode="on"
      />
    )
    const stationaryElements = getElements(stationaryGrab.container)
    expect(stationaryElements.wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite paused'
    )
    expect(stationaryElements.spriteFrame?.style.animationPlayState).toBe('paused')
    stationaryGrab.unmount()

    const horizontalDrag = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction({ dragging: true, dragAnimation: 'running-right' })}
        bobMode="on"
      />
    )
    const horizontalElements = getElements(horizontalDrag.container)
    expect(horizontalElements.wrapper.style.animation).toBe(
      'pet-bob 1.2s ease-in-out infinite paused'
    )
    expect(horizontalElements.spriteFrame?.style.animationPlayState).toBe('running')
  })

  it('disables bobbing in off mode while leaving sprite playback enabled', () => {
    stubReducedMotion(false)

    const staticRender = render(
      <PetCharacter
        pet={STATIC_IMAGE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="off"
      />
    )
    expect(getElements(staticRender.container).wrapper.style.animation).toBe('none')
    staticRender.unmount()

    const spriteRender = render(
      <PetCharacter
        pet={MULTI_FRAME_SPRITE_PET}
        size={120}
        baseAnimation="idle"
        interaction={createInteraction()}
        bobMode="off"
      />
    )
    const { wrapper, spriteFrame } = getElements(spriteRender.container)
    expect(wrapper.style.animation).toBe('none')
    expect(spriteFrame?.style.animation).toContain('steps(4)')
    expect(spriteFrame?.style.animationPlayState).toBe('running')
  })
})

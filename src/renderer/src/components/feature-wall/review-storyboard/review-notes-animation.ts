import { forceLayoutReflow } from '@/lib/overlay-interaction/force-layout-reflow'
import { NOTE_TARGETS } from './review-migration-scenario'
import { resetTerminal, runTerminalPhase } from './review-notes-terminal-phase'

/** The parts of the notes page that the animation moves; null while one is missing. */
function findNotesPageParts(root: HTMLDivElement) {
  const cursor = root.querySelector<HTMLDivElement>('[data-cursor]')
  const popover = root.querySelector<HTMLDivElement>('[data-note-popover]')
  const popInput = root.querySelector<HTMLDivElement>('[data-pop-input]')
  const popLine = root.querySelector<HTMLSpanElement>('[data-pop-line]')
  const addBtn = root.querySelector<HTMLButtonElement>('[data-add-note-btn]')
  const sendChip = root.querySelector<HTMLSpanElement>('[data-ai-notes-chip]')
  const sendBtn = root.querySelector<HTMLButtonElement>('[data-send-btn]')
  const sendMenu = root.querySelector<HTMLDivElement>('[data-send-menu]')
  const aiCount = root.querySelector<HTMLSpanElement>('[data-ai-count]')
  const diffBody = root.querySelector<HTMLDivElement>('[data-diff-body]')
  const diffScroll = root.querySelector<HTMLDivElement>('[data-diffscroll]')
  const term = root.querySelector<HTMLDivElement>('[data-term]')
  if (
    !cursor ||
    !popover ||
    !popInput ||
    !popLine ||
    !addBtn ||
    !sendChip ||
    !sendBtn ||
    !sendMenu ||
    !aiCount ||
    !diffBody ||
    !diffScroll ||
    !term
  ) {
    return null
  }
  return {
    cursor,
    popover,
    popInput,
    popLine,
    addBtn,
    sendChip,
    sendBtn,
    sendMenu,
    aiCount,
    diffBody,
    diffScroll,
    term
  }
}

/** Plays the notes page in a loop: write two notes, then send them to an agent. Returns its stop. */
export function startReviewNotesAnimation(root: HTMLDivElement): (() => void) | undefined {
  const parts = findNotesPageParts(root)
  if (!parts) {
    return undefined
  }
  const {
    cursor,
    popover,
    popInput,
    popLine,
    addBtn,
    sendChip,
    sendBtn,
    sendMenu,
    aiCount,
    diffBody,
    diffScroll,
    term
  } = parts

  let cancelled = false
  const timers: number[] = []
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const id = window.setTimeout(() => resolve(), ms)
      timers.push(id)
    })

  function findDiffRow(hunk: number, lineIdx: number): HTMLDivElement | null {
    return root.querySelector<HTMLDivElement>(
      `[data-hunk-idx="${hunk}"][data-line-idx="${lineIdx}"]`
    )
  }

  function moveCursor(anchor: HTMLElement, ox = 0, oy = 0): void {
    const pr = root.getBoundingClientRect()
    const ar = anchor.getBoundingClientRect()
    cursor.style.transform = `translate(${ar.left - pr.left + ox}px, ${ar.top - pr.top + oy}px)`
  }

  function anchorAddBtnTo(row: HTMLElement): void {
    const dr = diffBody.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    const x = rr.left - dr.left + 4
    const y = rr.top - dr.top + (rr.height - 18) / 2
    addBtn.style.left = `${x}px`
    addBtn.style.top = `${y}px`
    addBtn.classList.add('is-visible')
  }

  function anchorPopoverTo(row: HTMLElement): void {
    const dr = diffBody.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    const popH = popover.offsetHeight || 110
    const spaceBelow = dr.bottom - rr.bottom
    const flipAbove = spaceBelow < popH + 12
    if (flipAbove) {
      const yAbove = rr.top - dr.top - popH - 4
      popover.style.top = `${Math.max(8, yAbove)}px`
    } else {
      popover.style.top = `${rr.bottom - dr.top + 4}px`
    }
  }

  async function fillPopoverInput(text: string): Promise<void> {
    // Clear the placeholder before cursor arrival so it cannot flash before typing starts.
    popInput.innerHTML = '<span data-pop-typed></span><span class="ravs-caret"></span>'
    const typed = popInput.querySelector<HTMLSpanElement>('[data-pop-typed]')
    if (!typed) {
      return
    }
    for (const ch of text) {
      if (cancelled) {
        return
      }
      typed.textContent = (typed.textContent ?? '') + ch
      await wait(18)
    }
  }

  function showSavedNote(target: { hunk: number; lineIdx: number; body: string }): void {
    const slot = root.querySelector<HTMLDivElement>(`[data-hunk-slot="${target.hunk}"]`)
    if (!slot) {
      return
    }
    const lineEl = slot.querySelector<HTMLSpanElement>('[data-slot-line]')
    const bodyEl = slot.querySelector<HTMLSpanElement>('[data-slot-body]')
    const row = findDiffRow(target.hunk, target.lineIdx)
    if (row && lineEl) {
      const lns = row.querySelectorAll('.ravs-ln')
      lineEl.textContent = lns[1]?.textContent ?? ''
    }
    if (bodyEl) {
      bodyEl.textContent = target.body
    }
    slot.classList.add('is-visible')
  }

  function resetState(): void {
    root.querySelectorAll('[data-hunk-slot]').forEach((el) => el.classList.remove('is-visible'))
    popover.classList.remove('is-visible')
    popInput.innerHTML = ''
    addBtn.classList.remove('is-visible')
    sendChip.classList.remove('is-visible')
    sendMenu.classList.remove('is-visible')
    sendBtn.classList.remove('is-flash')
    aiCount.textContent = '0'
    diffScroll.classList.remove('is-hidden')
    term.classList.remove('is-visible')
    resetTerminal(term)
    cursor.classList.remove('is-visible', 'is-clicking')
    cursor.style.transition = 'none'
    cursor.style.transform = 'translate(-30px, 220px)'
    forceLayoutReflow(cursor)
    cursor.style.transition = ''
  }

  function getNewLineNo(target: { hunk: number; lineIdx: number }): string {
    const row = findDiffRow(target.hunk, target.lineIdx)
    const lns = row?.querySelectorAll('.ravs-ln')
    return lns?.[1]?.textContent ?? '?'
  }

  async function loop(): Promise<void> {
    while (!cancelled) {
      resetState()
      await wait(520)
      if (cancelled) {
        return
      }

      for (let i = 0; i < NOTE_TARGETS.length; i++) {
        const target = NOTE_TARGETS[i]
        const row = findDiffRow(target.hunk, target.lineIdx)
        if (!row) {
          continue
        }

        cursor.classList.add('is-visible')
        moveCursor(row, -8, 4)
        anchorAddBtnTo(row)
        await wait(700)
        if (cancelled) {
          return
        }

        moveCursor(addBtn, 4, 4)
        await wait(360)
        if (cancelled) {
          return
        }

        cursor.classList.add('is-clicking')
        await wait(220)
        if (cancelled) {
          return
        }
        cursor.classList.remove('is-clicking')
        addBtn.classList.remove('is-visible')
        const lns = row.querySelectorAll('.ravs-ln')
        popLine.textContent = lns[1]?.textContent ?? ''
        // Clear before showing the popover to prevent a placeholder flash.
        popInput.innerHTML = ''
        anchorPopoverTo(row)
        popover.classList.add('is-visible')
        moveCursor(popInput, 12, 18)
        await wait(280)
        if (cancelled) {
          return
        }

        await fillPopoverInput(target.body)
        if (cancelled) {
          return
        }
        await wait(360)
        if (cancelled) {
          return
        }

        const addPopBtn = popover.querySelector<HTMLButtonElement>('.ravs-pop-btn.is-add')
        if (addPopBtn) {
          moveCursor(addPopBtn, 30, 10)
        }
        await wait(280)
        if (cancelled) {
          return
        }
        cursor.classList.add('is-clicking')
        await wait(200)
        if (cancelled) {
          return
        }
        cursor.classList.remove('is-clicking')
        popover.classList.remove('is-visible')
        showSavedNote(target)
        aiCount.textContent = String(i + 1)
        if (!sendChip.classList.contains('is-visible')) {
          sendChip.classList.add('is-visible')
        }
        await wait(620)
        if (cancelled) {
          return
        }
      }

      moveCursor(sendBtn, 6, 8)
      await wait(420)
      if (cancelled) {
        return
      }
      cursor.classList.add('is-clicking')
      await wait(200)
      if (cancelled) {
        return
      }
      cursor.classList.remove('is-clicking')
      sendMenu.classList.add('is-visible')
      await wait(420)
      if (cancelled) {
        return
      }

      const claudeRow = sendMenu.querySelector<HTMLDivElement>('[data-send-row="claude"]')
      if (claudeRow) {
        claudeRow.classList.add('is-hot')
        moveCursor(claudeRow, 24, 10)
      }
      await wait(540)
      if (cancelled) {
        return
      }
      cursor.classList.add('is-clicking')
      await wait(220)
      if (cancelled) {
        return
      }
      cursor.classList.remove('is-clicking')
      if (claudeRow) {
        claudeRow.classList.remove('is-hot')
      }
      sendMenu.classList.remove('is-visible')
      sendBtn.classList.add('is-flash')
      await wait(560)
      if (cancelled) {
        return
      }
      sendBtn.classList.remove('is-flash')
      cursor.classList.remove('is-visible')

      await runTerminalPhase({
        term,
        diffScroll,
        wait,
        isCancelled: () => cancelled,
        getNewLineNo
      })
      if (cancelled) {
        return
      }

      await wait(800)
      if (cancelled) {
        return
      }
    }
  }

  void loop()

  return () => {
    cancelled = true
    timers.forEach((timer) => window.clearTimeout(timer))
  }
}

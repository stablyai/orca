import { extractAllOscTitleEntries } from '../../../../shared/agent-status/title/osc-title-extraction'
import { extractOscTitleScanTail } from '../../../../shared/agent-status/title/osc-title-scan-tail'

const EMPTY_OSC_TITLE_ENTRIES: readonly { title: string; end: number }[] = []

export type PreScannedHeadlessTerminalChunk = {
  escapeTail?: { before: string; after: string }
  oscTitle?: {
    title: string | null
    hasFreebuffTitle: boolean
    cleanTail: boolean
    /** Safe to reuse for Freebuff tracker without running its own title tail scan. */
    completeInChunk: boolean
  }
}

export type PreScannedPtyChunkOscTitles = {
  titleInput: string
  nextTitleScanTail: string
  titleEntries: readonly { title: string; end: number }[]
  cleanHasOscIntroducer: boolean
  headlessOscTitle?: PreScannedHeadlessTerminalChunk['oscTitle']
}

/** Extract OSC 0/1/2 titles and tail state once per PTY chunk for title tracking, headless emulation, and Freebuff. */
export function preScanPtyChunkOscTitles(
  rawData: string,
  cleanData: string,
  previousTitleScanTail: string | undefined
): PreScannedPtyChunkOscTitles {
  const cleanHasOscIntroducer = cleanData.includes('\x1b]')
  const titleInput = previousTitleScanTail ? `${previousTitleScanTail}${cleanData}` : cleanData
  let titleEntries: readonly { title: string; end: number }[] = EMPTY_OSC_TITLE_ENTRIES
  let nextTitleScanTail = ''
  if (previousTitleScanTail || cleanHasOscIntroducer) {
    nextTitleScanTail = extractOscTitleScanTail(titleInput)
    if (cleanHasOscIntroducer || titleInput.includes('\x1b]')) {
      titleEntries = extractAllOscTitleEntries(titleInput)
    }
  } else if (cleanData.endsWith('\x1b')) {
    nextTitleScanTail = '\x1b'
  }

  let headlessOscTitle: PreScannedHeadlessTerminalChunk['oscTitle']
  if (cleanData === rawData) {
    const lastEntry = titleEntries.at(-1)
    let hasFreebuffTitle = false
    for (const entry of titleEntries) {
      if (entry.title.startsWith('Freebuff: ')) {
        hasFreebuffTitle = true
        break
      }
    }
    const completeInChunk = !previousTitleScanTail && nextTitleScanTail.length === 0
    const cleanTail =
      completeInChunk &&
      !rawData.endsWith('\x1b') &&
      (!cleanHasOscIntroducer ||
        (!rawData.includes('\x1b]7;') &&
          lastEntry !== undefined &&
          lastEntry.end > rawData.lastIndexOf('\x1b]')))
    headlessOscTitle = {
      title: lastEntry?.title ?? null,
      hasFreebuffTitle,
      cleanTail,
      completeInChunk
    }
  }

  return {
    titleInput,
    nextTitleScanTail,
    titleEntries,
    cleanHasOscIntroducer,
    headlessOscTitle
  }
}

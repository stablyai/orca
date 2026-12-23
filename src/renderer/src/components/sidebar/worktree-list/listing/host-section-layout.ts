import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RenderRow } from './render-row'
import { HOST_SECTION_INSET } from '../rows/indentation'

export type HostSectionRange = {
  readonly hostId: ExecutionHostId
  readonly headerIndex: number
  readonly endIndex: number
}

export type HostSectionLayout = {
  readonly hasHostSections: boolean
  readonly firstHostHeaderIndex: number
  readonly sections: readonly HostSectionRange[]
  readonly getRowHostInset: (index: number) => number
}

const EMPTY_SECTIONS: readonly HostSectionRange[] = []
const ZERO_INSET = (): number => 0

const EMPTY_HOST_SECTION_LAYOUT: HostSectionLayout = {
  hasHostSections: false,
  firstHostHeaderIndex: -1,
  sections: EMPTY_SECTIONS,
  getRowHostInset: ZERO_INSET
}

export function buildHostSectionLayout(rows: readonly RenderRow[]): HostSectionLayout {
  let firstHostHeaderIndex = -1
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index].type === 'host-header') {
      firstHostHeaderIndex = index
      break
    }
  }
  if (firstHostHeaderIndex === -1) {
    return EMPTY_HOST_SECTION_LAYOUT
  }

  const inExpandedHost = new Uint8Array(rows.length)
  const sections: HostSectionRange[] = []
  let openHostId: ExecutionHostId | null = null
  let openHeaderIndex = -1

  const closeOpenSection = (endIndex: number): void => {
    if (openHostId !== null && endIndex > openHeaderIndex) {
      sections.push({
        hostId: openHostId,
        headerIndex: openHeaderIndex,
        endIndex
      })
    }
    openHostId = null
    openHeaderIndex = -1
  }

  for (let index = firstHostHeaderIndex; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.type === 'host-header') {
      closeOpenSection(index - 1)
      if (!row.collapsed) {
        openHostId = row.hostId
        openHeaderIndex = index
      }
      continue
    }
    if (openHostId !== null) {
      inExpandedHost[index] = 1
    }
  }
  closeOpenSection(rows.length - 1)

  return {
    hasHostSections: true,
    firstHostHeaderIndex,
    sections,
    getRowHostInset: (index: number) => (inExpandedHost[index] === 1 ? HOST_SECTION_INSET : 0)
  }
}

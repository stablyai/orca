import type { SheetsEditView } from '../../shared/google/google-sheets-edit-types'
import { untrustedContent } from '../../shared/quoted-text-fence'
import {
  getPresentStringFlag,
  getRequiredFiniteNumber,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callGoogle, googleCallParams } from './google-call'

function target(flags: HandlerContext['flags']) {
  const tab = getPresentStringFlag(flags, 'tab')
  if (tab?.trim() === '') {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --tab')
  }
  return {
    ...googleCallParams(flags),
    ref: getRequiredStringFlag(flags, 'ref'),
    ...(tab === undefined ? {} : { tab })
  }
}

function formatEdit(view: SheetsEditView): string {
  return [
    `${view.done}: ${view.id} · ${view.link}`,
    untrustedContent(
      'names as Google has them',
      [
        `Title: ${view.title}`,
        `Tab: ${view.tab}`,
        ...(view.range ? [`Range: ${view.range}`] : [])
      ].join('\n')
    )
  ].join('\n')
}

export const GOOGLE_SHEETS_EDIT_HANDLERS: Record<string, CommandHandler> = {
  'sheets sort': async ({ flags, client, json }) => {
    const order = getPresentStringFlag(flags, 'order')
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.sort', {
      ...target(flags),
      range: getRequiredStringFlag(flags, 'range'),
      column: getRequiredStringFlag(flags, 'column'),
      ...(order === undefined ? {} : { order })
    })
    printResult(result, json, formatEdit)
  },
  'sheets delete': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.delete', {
      ...target(flags),
      axis: getRequiredStringFlag(flags, 'axis'),
      start: getRequiredFiniteNumber(flags, 'start'),
      count: getRequiredFiniteNumber(flags, 'count')
    })
    printResult(result, json, formatEdit)
  },
  'sheets insert': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.insert', {
      ...target(flags),
      axis: getRequiredStringFlag(flags, 'axis'),
      start: getRequiredFiniteNumber(flags, 'start'),
      count: getRequiredFiniteNumber(flags, 'count')
    })
    printResult(result, json, formatEdit)
  },
  'sheets tab-delete': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.tabDelete', {
      ...target(flags),
      tab: getRequiredStringFlag(flags, 'tab')
    })
    printResult(result, json, formatEdit)
  },
  'sheets tab-duplicate': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.tabDuplicate', {
      ...target(flags),
      title: getRequiredStringFlag(flags, 'title')
    })
    printResult(result, json, formatEdit)
  },
  'sheets tab-rename': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.tabRename', {
      ...target(flags),
      title: getRequiredStringFlag(flags, 'title')
    })
    printResult(result, json, formatEdit)
  },
  'sheets tab-create': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.tabCreate', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      title: getRequiredStringFlag(flags, 'title')
    })
    printResult(result, json, formatEdit)
  },
  'sheets clear': async ({ flags, client, json }) => {
    const result = await callGoogle<SheetsEditView>(client, 'google.sheets.clear', {
      ...target(flags),
      range: getRequiredStringFlag(flags, 'range')
    })
    printResult(result, json, formatEdit)
  }
}

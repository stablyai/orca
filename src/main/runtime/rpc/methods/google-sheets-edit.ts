import { clearSheet } from '../../../google/google-sheets-clear'
import { createSheetTab } from '../../../google/google-sheets-tab-mutations'
import {
  SheetsClearParams,
  SheetsTabCreateParams
} from '../../../../shared/rpc-contract/google-sheets-edit-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_SHEETS_EDIT_METHODS = [
  defineMethod({
    name: 'google.sheets.tabCreate',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsTabCreateParams,
    handler: async (params, context) =>
      createSheetTab(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.clear',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsClearParams,
    handler: async (params, context) =>
      clearSheet(await googleApiForCaller(params, context), params)
  })
] as const

import { clearSheet } from '../../../google/google-sheets-clear'
import { SheetsClearParams } from '../../../../shared/rpc-contract/google-sheets-edit-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_SHEETS_EDIT_METHODS = [
  defineMethod({
    name: 'google.sheets.clear',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsClearParams,
    handler: async (params, context) =>
      clearSheet(await googleApiForCaller(params, context), params)
  })
] as const

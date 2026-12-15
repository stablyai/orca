import { clearSheet } from '../../../google/google-sheets-clear'
import { sortSheet } from '../../../google/google-sheets-sort'
import {
  deleteSheetDimensions,
  insertSheetDimensions
} from '../../../google/google-sheets-dimensions'
import {
  createSheetTab,
  deleteSheetTab,
  duplicateSheetTab,
  renameSheetTab
} from '../../../google/google-sheets-tab-mutations'
import {
  SheetsClearParams,
  SheetsSortParams,
  SheetsInsertParams,
  SheetsDeleteParams,
  SheetsTabCreateParams,
  SheetsTabRenameParams,
  SheetsTabDuplicateParams,
  SheetsTabDeleteParams
} from '../../../../shared/rpc-contract/google-sheets-edit-params'
import { defineMethod } from '../core'
import { googleApiForCaller } from '../google-caller-api'

export const GOOGLE_SHEETS_EDIT_METHODS = [
  defineMethod({
    name: 'google.sheets.sort',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsSortParams,
    handler: async (params, context) => sortSheet(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsDeleteParams,
    handler: async (params, context) =>
      deleteSheetDimensions(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.insert',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsInsertParams,
    handler: async (params, context) =>
      insertSheetDimensions(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.tabDelete',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsTabDeleteParams,
    handler: async (params, context) =>
      deleteSheetTab(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.tabDuplicate',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsTabDuplicateParams,
    handler: async (params, context) =>
      duplicateSheetTab(await googleApiForCaller(params, context), params)
  }),
  defineMethod({
    name: 'google.sheets.tabRename',
    permission: 'workspace',
    share: 'not-shared',
    params: SheetsTabRenameParams,
    handler: async (params, context) =>
      renameSheetTab(await googleApiForCaller(params, context), params)
  }),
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

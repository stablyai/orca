import {
  BRIDGE_APP_VERB,
  appActParamsSchema,
  appActResultSchema
} from '../app-page/bridge-app-page'
import { BRIDGE_ALERT_VERB, alertParamsSchema, alertResultSchema } from './bridge-alert-verb'

export const APP_PAGE_VERB_NAMES = [BRIDGE_ALERT_VERB, BRIDGE_APP_VERB] as const

export const APP_PAGE_VERBS = {
  [BRIDGE_ALERT_VERB]: { params: alertParamsSchema, result: alertResultSchema },
  [BRIDGE_APP_VERB]: { params: appActParamsSchema, result: appActResultSchema }
}

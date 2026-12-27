import { RELAY_REGIONS } from '@orca-cloud/relay-contract/relay-regions'

// Region CHECK lists come from the contract so a new region cannot leave a
// column rejecting values the rest of the relay already accepts.
export const REGION_LIST = RELAY_REGIONS.map((region) => `'${region}'`).join(', ')

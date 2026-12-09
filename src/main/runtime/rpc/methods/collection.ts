import { defineMethod } from '../core'
import {
  CollectionCreate,
  CollectionSelector,
  CollectionUpdate
} from '../../../../shared/rpc-contract/collection-params'

export const COLLECTION_METHODS = [
  defineMethod({
    name: 'collection.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({ collections: runtime.collections.listCollections() })
  }),
  defineMethod({
    name: 'collection.create',
    permission: 'workspace',
    share: 'not-shared',
    params: CollectionCreate,
    handler: async (params, { runtime }) => ({
      collection: await runtime.collections.createCollection(params)
    })
  }),
  defineMethod({
    name: 'collection.update',
    permission: 'workspace',
    share: 'not-shared',
    params: CollectionUpdate,
    handler: async (params, { runtime }) => ({
      collection: await runtime.collections.updateCollection(params.collectionId, params.updates)
    })
  }),
  defineMethod({
    name: 'collection.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: CollectionSelector,
    handler: async (params, { runtime }) =>
      runtime.collections.deleteCollection(params.collectionId)
  })
]

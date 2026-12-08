import path from 'node:path'
import { defineMethod, notShared } from '../../core'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { ColabSettingsParams } from '../../../../../shared/rpc-contract/accounts/colab-params'

export const COLAB_SETTINGS_METHOD = defineMethod({
  name: 'accounts.colab',
  ...notShared('accounts-admin'),
  params: ColabSettingsParams,
  handler: async (request) => {
    const base = path.join(getAppEnvironment().getPath('userData'), 'colab-runs')
    const accounts = await import('../../../../../shared/colab/accounts')
    switch (request.action) {
      case 'accounts':
        return accounts.listAccounts(base)
      case 'add':
        return accounts.saveAccount(base, request.label, request.file)
      case 'forget':
        await accounts.forgetAccount(base, request.id)
        return {}
      case 'usage':
        return accounts.accountUsage(base, request.id)
      case 'runs':
        return (await import('../../../../../shared/colab/history')).listRuns(base)
      case 'status':
        return (await import('../../../../../shared/colab/history')).runDetail(base, request.id)
      case 'result':
        return (await import('../../../../../shared/colab/history')).readResult(
          base,
          request.id,
          request.file
        )
    }
  }
})

import { defineFixture } from '../../component-fixtures/component-fixture'
import { SecretRequestCard } from './SecretRequestCards'

const now = Date.UTC(2026, 11, 10, 12)

export const projectScope = defineFixture({
  width: 380,
  render: () => (
    <SecretRequestCard
      request={{
        card: {
          id: 'sr_fixture_project',
          name: 'NPM_TOKEN',
          why: 'Publish acme-web 2.4.0 to the registry',
          scope: 'project',
          keptIn: 'acme-web',
          askedFrom: 'acme-web / release-2.4',
          createdAt: now,
          expiresAt: now + 30 * 60_000
        },
        target: { kind: 'environment', environmentId: 'build-box-1' },
        hostName: 'build-box-1'
      }}
      onRespond={async () => undefined}
    />
  )
})

export const onceScope = defineFixture({
  width: 380,
  render: () => (
    <SecretRequestCard
      request={{
        card: {
          id: 'sr_fixture_once',
          name: 'DEPLOY_KEY',
          why: 'One deploy to ci-pool',
          scope: 'once',
          keptIn: null,
          createdAt: now,
          expiresAt: now + 30 * 60_000
        },
        target: { kind: 'local' },
        hostName: null
      }}
      onRespond={async () => undefined}
    />
  )
})

export const verifyAfterWrongTry = defineFixture({
  width: 380,
  render: () => (
    <SecretRequestCard
      request={{
        card: {
          id: 'sr_fixture_verify',
          name: 'BACKUP_PASSPHRASE',
          why: 'Check you still know the backup passphrase',
          scope: 'once',
          keptIn: null,
          verify: { triesLeft: 2 },
          createdAt: now,
          expiresAt: now + 30 * 60_000
        },
        target: { kind: 'local' },
        hostName: null
      }}
      onRespond={async () => undefined}
    />
  )
})

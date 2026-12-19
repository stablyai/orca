# GitHub App (optional, not registered)

`github-app-manifest.json` describes the app Quibo would need if it ever stops relying on the local `gh` login. Nothing registers or reads it today.

## Permissions

All repository permissions, all read-only.

| Permission      | Why                                                | Events it allows                      |
| --------------- | -------------------------------------------------- | ------------------------------------- |
| `metadata`      | Required by GitHub for every app                   | none                                  |
| `pull_requests` | Review state and mergeability                      | `pull_request`, `pull_request_review` |
| `checks`        | Check runs from GitHub Actions and other apps      | `check_run`, `check_suite`            |
| `statuses`      | Legacy commit statuses some CI services still post | `status`                              |
| `issues`        | Issue state linked to a ticket                     | `issues`                              |

Quibo asks for no write access, no `contents`, and no organization or account permissions.

## Registering later

1. Replace `hook_attributes.url` with a real HTTPS endpoint and set `active` to `true`, or leave webhooks off and poll.
2. Submit the JSON through GitHub's [app manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) from the account that will own the app.
3. Keep the returned private key and webhook secret outside the repository.

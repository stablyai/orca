# Organisation secrets

Two levels of secrets, kept by Quibo without changes to Orca (Q-502).

## Where values live

| Secret                                            | Kept in                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| Organisation                                      | `quibo-organisation-secrets.json` in the app's data folder, sealed |
| App, Staging and Production                       | The same file, sealed                                              |
| App, Development (every secret an app had before) | Orca's project secrets, where they already were. Not moved         |

- Everything is per computer. Nothing is copied to another computer, the engine database, or sync.
- Each value is sealed with the operating system's store (Keychain, DPAPI, or the Linux keyring).
  Without one, saving is refused. That includes headless servers, whose key is a file beside the data.
- The seal covers the organisation, app, environment and name with the value. A sealed value placed
  under another organisation or app does not open.
- A secrets file that cannot be read is never overwritten.
- Secrets belong to the organisation's stable id, so a rename keeps them and another organisation at
  the same address does not get them.

## Who can read them

- `quibo.listSecrets`, `quibo.setSecret` and `quibo.deleteSecret` never answer with a value, and refuse
  every caller that is not a person's window: the CLI that agents run and plugins get an error.
- Reveal is not an RPC. It is an IPC call from Quibo's own window, for secrets of the computer the
  window runs on. For another computer, open Quibo there.
- Development values of an app keep Orca's rule: they are never shown again.
- This is not a boundary against a program that runs as the same operating system user and can ask that
  user's keychain.

## How an agent gets them

Orca gives a project's secrets to new terminals and agents in that project's workspaces. It has no hook
for a second source, so Quibo binds a sealed copy of each organisation secret to the project, through
the functions Orca exports, and records which bindings it made.

For each name, in this order:

1. The app has its own Development value, from any source, or a plain environment variable: that is used.
2. The organisation has one: a copy is bound to the app.
3. Neither: nothing.

With **Keep credentials away from agents** on, names such as `*_TOKEN` and `*_KEY` are not given to
terminals or agents at all, also not the app's own: see [the credential broker](CREDENTIAL-BROKER.md).

Staging and Production have no path to a terminal or an agent.

A binding that changed after Quibo made it belongs to the app from then on. When the organisation's
secret changes or is deleted, its copies are replaced or removed. Copies are checked when a secret
changes, when an app's secrets are open, and when the organisation's list of apps is read again.

Signing out of an organisation takes its copies back on that computer, also when it was the last one.
Its secrets stay sealed in the file. They are given out again after signing in with at least two of the
same name, engine address and token file path, because that keeps the organisation's stable id. Removing
an organisation by hand under **Plugins > Quibo Factory** takes them back only while another one is left.

An app gets the copies only when its repository is certainly in this organisation (same Git remote or
folder) and in no other organisation on the computer. Until the app list of every organisation there has
been read once, no app gets any.

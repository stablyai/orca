# Organisations and roles

In Quibo, one engine database is one organisation. There is no "create organisation" command: the
first engine start (or `quibo-engine init`) creates the first owner. See
[Engine setup](./ENGINE-SETUP.md).

## Roles

| Role         | Can read                             | Can create and change tickets | Manages members, projects and budgets          |
| ------------ | ------------------------------------ | ----------------------------- | ---------------------------------------------- |
| owner        | yes                                  | yes                           | yes                                            |
| admin        | yes                                  | yes                           | yes, but cannot add, change or remove an owner |
| member       | yes                                  | yes                           | no                                             |
| viewer       | yes                                  | no                            | no                                             |
| cloud-runner | projects, workflows and tickets only | updates existing tickets      | no                                             |

Rules the engine enforces:

- There is always at least one owner.
- You cannot remove yourself. Another owner or admin does it.
- Removing a member also removes their database login.
- Agents cannot manage members or projects.

## Managing members

The factory Members panel adds and removes members and changes roles; the engine refuses changes your role does not allow. The CLI has `quibo-engine member add|role|remove|login`; there is no MCP tool, because agents cannot manage members. The panel does not create logins. The engine API has these operations:
`members.list`, `members.add(name, role)`, `members.setRole(id, role)`, `members.remove(id)` and
`members.createLogin(id, { reset })`.

Example, using the token file from [Engine setup](./ENGINE-SETUP.md):

```sh
printf 'authorization: Bearer %s\n' "$(cat "$HOME/.quibo-engine-token")" |
  curl -s http://127.0.0.1:7741/rpc -H @- -H 'x-quibo-protocol: 1' \
    -d '{"method":"members.add","args":["Sam","member"]}'
```

The reply is `{"result": ...}` or `{"error": {"code": ..., "message": ...}}`.

## Member database logins

`members.createLogin(id)` returns a database login and password. It is refused if the member
already has a login, so re-running it never changes a password. To replace one, call
`members.createLogin(id, { reset: true })`; the old login stops working. Only an owner or admin can
do this (only an owner for another owner), and over a member database login never for yourself.
The database then limits what
that member can read and change (PostgreSQL row level security). The engine's database user needs
the `CREATEROLE` permission to create logins. A connection as the database table owner is not
limited by these rules.

There is no member sign-in screen: the member puts the login in the `QUIBO_ENGINE_CENTRAL_DSN` URL
on their computer, as in [engine setup](./ENGINE-SETUP.md#5-members-and-logins). Member logins can
read [goals](./GOALS.md), and only an owner or admin can change them.

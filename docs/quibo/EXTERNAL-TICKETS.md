# Tickets another tool keeps

`quibo-engine sync-external` brings tickets from a Notion database and a folder of herdr tasks into
the engine, and keeps them up to date. It only reads: Notion gets queries, GitHub gets
`gh pr view`, and nothing is written in the herdr folder. The app writes to Notion only when a
person picks a status or comments on a card, so a synced ticket never changes its card.

It can run again at any time. A ticket is found by its Notion page or its key (`AB-12`), so a second
run creates nothing and only follows what changed.

## Run it

```sh
quibo-engine sync-external --config /absolute/path/external.json --dry-run
quibo-engine sync-external --config /absolute/path/external.json --apply
```

Add `--finished-since 2026-03-10` to leave out tickets that were finished before that day. The day is
the card's `Completed At`, or its last edit when that is empty; a ticket finished in herdr without a
card has no day and is left out. This only decides what is brought in for the first time: a ticket
that is already in the engine stays up to date, and one that is not finished is never left out. The
summary says how many were skipped.

The counts go to stderr and the list, as JSON, to stdout. The exit code is 1 when a ticket could not
be matched (`conflict`). If any source cannot be read, nothing is written. Run it with a token of an
owner or admin, on the central engine: a linked computer gets the tickets through its normal sync.

## Configuration

Keep this file outside the repository. The Notion token stays in the environment variable it names.

```json
{
  "notion": {
    "tokenEnv": "NOTION_EXAMPLE_TOKEN",
    "databaseId": "00000000-0000-0000-0000-000000000000",
    "idProperty": "Id",
    "statusProperty": "Status",
    "priorityProperty": "Priority",
    "completedProperty": "Completed At",
    "people": { "property": "Assignee user", "userIds": ["11111111-1111-1111-1111-111111111111"] },
    "relation": { "property": "Assignee", "pageIds": ["22222222-2222-2222-2222-222222222222"] }
  },
  "herdrTasks": "/absolute/path/tasks",
  "githubOwner": "acme",
  "heldKeys": ["AB-12"],
  "projects": { "default": "Web", "byRepo": { "shop-api": "API" } }
}
```

- `people` and `relation` choose the cards, joined by "or", as the organisation's Notion mapping in
  the app does. Use the same values, so the engine has every card that Tasks lists.
- `heldKeys` are tickets herdr keeps even without a pull request.
- `projects` names engine projects: the default, and the one for the repository of a pull request.

## Who has the ticket

| Found                                               | In the engine                                     |
| --------------------------------------------------- | ------------------------------------------------- |
| herdr has code or a pull request, or it is held     | `herdr`, with herdr's phase                       |
| The same, all merged, and the card waits for deploy | `herdr`, with the phase `deploy`                  |
| herdr has only a spec, or the card is not started   | Quibo's own ticket, waiting for Launch            |
| No herdr folder, and the card is already under way  | `outside`, with the phase the card's status means |
| Deployed, or finished in herdr                      | `finished`, done                                  |
| Anything that cannot be read or is contradictory    | The holder it has, with the phase `unknown`       |

The age of a synced ticket counts from when its card was made, and is not known without a card.

A ticket with a holder is read-only. The engine refuses to launch, claim, approve, link or change
it, and so does the database itself, also when Run agents and Auto-start are on. Only the next sync
can hand it to Quibo.

A Quibo ticket that someone launched, cancelled or finished here is `kept`: a later sync updates
only what the other tool says of it, never its state, title or text.

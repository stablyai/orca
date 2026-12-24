# Notion as a task source

You can browse tasks from a Notion database in Quibo and start a workspace from one. This is
separate from the Quibo engine.

Unverified: this has not been tried against a live Notion workspace. Its tests use made-up data.

## Set up

1. In Notion, create an **internal integration** and give it the **Update content** and
   **Insert comments** capabilities (plus reading content). Copy its token.
2. In Notion, share your task database with that integration.
3. In Quibo, open **Settings** and go to the **Tasks** section.
4. Under **Connect Notion**, paste the token into **Integration token** and press **Connect**.
5. Under **Choose a task database**, pick your database.
6. Turn on **Show Notion in Tasks**.

Only internal integration tokens work.

## One connection per organisation

Each organisation in Quibo can have its own Notion token and task database. In Quibo, open **Tasks**
for the organisation and choose **Connect Notion**, paste its token and pick its database. The
welcome screen offers the same steps after you add your first organisation. The **Notion** button in
Tasks changes or removes the connection later. Another organisation's connection is not affected.

**If you connected Notion before organisations had their own connection**, nothing changes until you
decide. With two or more organisations, Tasks asks **Which organisation uses this Notion
connection?** After you choose, only that organisation uses it and the others show **Connect
Notion**. The choice is made once; to use the same workspace in another organisation, connect it
there with the token.

**Settings > Tasks** and the Orca **Tasks** page belong to no organisation. They keep using the
first connection, also after the choice.

| File in `~/.orca`                   | Holds                                                         |
| ----------------------------------- | ------------------------------------------------------------- |
| `notion-token.enc`, `notion-*.json` | The first connection. Kept after the choice, for old builds   |
| `quibo-notion/<organisation id>/`   | The same files for one organisation, token encrypted          |
| `quibo-notion/connections.json`     | Which organisations read their own folder                     |
| `quibo-organisation-ids.json`       | The id of each organisation. It stays the same after a rename |

An organisation keeps its id when its name, engine address or token file changes, one at a time. If
two of them change at once, Quibo treats it as a new organisation and asks you to connect Notion
again.

## Field mapping

When you pick a database, Quibo guesses the mapping and saves it straight away. Check these:

- **Status property** (a Notion status or select property)
- **Assignee property** (a people property)
- **Priority property** (a select property)
- **Task status for each option**: **To do**, **In progress**, **Done** or **Not mapped**

If your database assigns tasks through a relation to a people directory, the people property can be
empty. Add `"assigneeRelation": { "property": "Assignee", "pageIds": ["<your person page id>"] }`
next to `assigneeUserIds` in `notion-task-mappings.json` to list those tasks too.

A project can use a different database: set **Notion database** in the project settings, or choose
**Use workspace default**.

## Work with tasks

In the **Tasks** view you can search by title, refresh and load more. A project's own database is
used when exactly one project is selected. Open a task to read it, change its status to an
existing option, or add a comment. **Open in Notion** shows the original.

**Start workspace** opens the new workspace form with the task linked and a suggested name. It
passes the task title and link; do not assume the agent receives the page text.

You cannot create or edit tasks, assignees or priority from Quibo. Very long pages are cut off,
and child pages and databases inside a task are not shown.

## Problems

| Message                                                                      | What to do                         |
| ---------------------------------------------------------------------------- | ---------------------------------- |
| This token is not a Notion internal integration token.                       | Use an internal integration token. |
| No databases found. Share a database with your integration in Notion.        | Share the database, step 2.        |
| Give the Notion integration the "Update content" capability, then try again. | Add the capability in Notion.      |
| No status property is mapped. Choose one in Settings.                        | Set **Status property**.           |
| That status no longer exists. Reload the task.                               | Refresh the task.                  |
| Notion is rate limiting requests. Try again shortly.                         | Wait and retry.                    |

Notion tasks are not available in the mobile app.

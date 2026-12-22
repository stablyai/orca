-- Where the last commit of the ticket's open pull request is deployed. The table's policies and
-- triggers cover it.
ALTER TABLE ticket_facts ADD COLUMN preview_url text;

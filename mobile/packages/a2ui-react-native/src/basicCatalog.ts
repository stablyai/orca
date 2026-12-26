import { Catalog } from "@a2ui/web_core/v0_9";
import { BASIC_FUNCTIONS } from "@a2ui/web_core/v0_9/basic_catalog";
import type { ReactComponentImplementation } from "./adapter";
import { OpenUrlImplementation } from "./functions/openUrl";

import { Column } from "./components/layout/Column";
import { Row } from "./components/layout/Row";
import { List } from "./components/layout/List";

import { Text } from "./components/content/Text";
import { Image } from "./components/content/Image";
import { Icon } from "./components/content/Icon";
import { Divider } from "./components/content/Divider";
import { Video } from "./components/content/Video";
import { AudioPlayer } from "./components/content/AudioPlayer";

import { Button } from "./components/interactive/Button";
import { TextField } from "./components/interactive/TextField";
import { CheckBox } from "./components/interactive/CheckBox";
import { Slider } from "./components/interactive/Slider";
import { DateTimeInput } from "./components/interactive/DateTimeInput";
import { ChoicePicker } from "./components/interactive/ChoicePicker";

import { Card } from "./components/container/Card";
import { Modal } from "./components/container/Modal";
import { Tabs } from "./components/container/Tabs";

const basicComponents: ReactComponentImplementation[] = [
  Text,
  Image,
  Icon,
  Video,
  AudioPlayer,
  Row,
  Column,
  List,
  Card,
  Tabs,
  Divider,
  Modal,
  Button,
  TextField,
  CheckBox,
  ChoicePicker,
  Slider,
  DateTimeInput,
];

const basicFunctions = [
  ...BASIC_FUNCTIONS.filter((fn) => fn.name !== "openUrl"),
  OpenUrlImplementation,
];

export const basicCatalog = new Catalog<ReactComponentImplementation>(
  "https://a2ui.org/specification/v0_9/basic_catalog.json",
  basicComponents,
  basicFunctions,
);

export {
  Text,
  Image,
  Icon,
  Video,
  AudioPlayer,
  Row,
  Column,
  List,
  Card,
  Tabs,
  Divider,
  Modal,
  Button,
  TextField,
  CheckBox,
  ChoicePicker,
  Slider,
  DateTimeInput,
};

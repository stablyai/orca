import { TextApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Text as RNText } from "react-native";
import { createReactComponent } from "../../adapter";
import { useSpacing } from "../../context/SpacingContext";
import { useTextColor } from "../../context/TextColorContext";

export const Text = createReactComponent(TextApi, ({ props }) => {
  const text = props.text ?? "";
  const overrideColor = useTextColor();
  const spacing = useSpacing();
  const zeroMargin = spacing?.zeroMargin === true;

  const variant = props.variant ?? "body";

  let styleClass = "text-base text-a2ui-text dark:text-a2ui-dark-text";

  switch (variant) {
    case "h1":
      styleClass =
        "text-4xl font-extrabold leading-tight text-a2ui-text dark:text-a2ui-dark-text";
      break;
    case "h2":
      styleClass =
        "text-3xl font-bold leading-tight text-a2ui-text dark:text-a2ui-dark-text";
      break;
    case "h3":
      styleClass =
        "text-2xl font-bold leading-tight text-a2ui-text dark:text-a2ui-dark-text";
      break;
    case "h4":
      styleClass =
        "text-2xl font-semibold leading-tight text-a2ui-text dark:text-a2ui-dark-text";
      break;
    case "h5":
      styleClass =
        "text-xl font-semibold leading-tight text-a2ui-text dark:text-a2ui-dark-text";
      break;
    case "caption":
      styleClass =
        "text-xs italic text-a2ui-text-muted dark:text-a2ui-dark-text-muted";
      break;
    case "body":
    default:
      styleClass = "text-base text-a2ui-text dark:text-a2ui-dark-text";
      break;
  }

  return (
    <RNText
      className={`${styleClass} ${zeroMargin ? "m-0" : "m-a2ui-leaf"}`}
      style={overrideColor ? { color: overrideColor } : undefined}
      selectable
    >
      {text}
    </RNText>
  );
});
